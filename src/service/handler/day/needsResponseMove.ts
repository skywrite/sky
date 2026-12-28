import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Hono } from 'hono'
import { ItemEditError } from '#lib/nbfs/listBlocks.ts'
import { writePlanningChanges } from '#lib/nbfs/planningChanges.ts'
import { recordReminderCreated } from '#lib/nbfs/reminderState.ts'
import type { NeedsResponseHost, NeedsResponseItem, NeedsResponseList } from '#lib/needsResponse/mod.ts'
import { hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { categorizeItem, type CategorizeItem, type ItemCategory } from './category.ts'
import isDay from './isDay.ts'
import { bodyOf, type ItemRoutesOptions } from './itemContext.ts'
import type { DayView } from './mod.ts'
import { addPlanItem, removePlanItem } from './planningText.ts'

export type NeedsResponseMoveKind = 'todos' | 'reminders'

export interface NeedsResponseMoveResult {
  view: DayView
  needsResponse: NeedsResponseList
  undo: string
  message: string
  kind: NeedsResponseMoveKind
  category: ItemCategory
  text: string
  day: string
}

export interface NeedsResponseMoveOptions extends ItemRoutesOptions {
  /** Default day to file into when the caller does not specify `day` (the notebook's open day). */
  defaultDay: () => string
  /** Classifies moved To-dos into Professional or Personal; defaults to the shared day categorizer. */
  categorize?: CategorizeItem
}

interface MoveRepeat {
  id: string
  version: string
}

interface MoveOperation {
  day: string
  request: string
  file: string
  before: string | undefined
  after: string
  list: string
  raw: string
  dismissedIds: string[]
  kind: NeedsResponseMoveKind
  category: ItemCategory
  text: string
  message: string
  expires: number
  undone: boolean
}

const UUID = /^[a-f0-9-]{36}$/
const MAX_SUMMARY_LENGTH = 200
const MAX_REPEATS = 50
const OPERATION_TTL_MS = 10 * 60_000
const MAX_OPERATIONS = 200

function compactContextLabel(label: string | undefined): string {
  if (!label) return ''
  const trimmed = label.trim().replace(/\s+/g, ' ')
  if (!trimmed) return ''
  if (trimmed.startsWith('#')) return trimmed
  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length > 2) return `Group (${parts.length})`
  return trimmed
}

function truncateSummary(summary: string): string {
  const clean = summary.trim().replace(/\s+/g, ' ')
  if (clean.length <= MAX_SUMMARY_LENGTH) return clean
  const slice = clean.slice(0, MAX_SUMMARY_LENGTH - 1)
  const space = slice.lastIndexOf(' ')
  return `${(space > MAX_SUMMARY_LENGTH * 0.6 ? slice.slice(0, space) : slice).trimEnd()}…`
}

function encodeMarkdownPath(relativePath: string): string {
  return relativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29'))
    .join('/')
}

function relativeSavedPath(savedPath: string | undefined, dayFilePath: string, markdownBaseDir: string): string | null {
  if (!savedPath?.trim()) return null
  const base = path.resolve(markdownBaseDir)
  const target = path.resolve(base, savedPath)
  const fromBase = path.relative(base, target)
  if (!fromBase || fromBase.startsWith('..') || path.isAbsolute(fromBase)) return null
  const relative = path
    .relative(path.dirname(path.resolve(dayFilePath)), target)
    .split(path.sep)
    .join('/')
  return relative ? encodeMarkdownPath(relative) : null
}

function hasReadableName(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value)
}

/**
 * Formats a Needs Response item as a single-line To-do or Reminder bullet, keeping its source link.
 * External links (Slack, Gmail) sit at the end so Today renders them as clickable chips; saved captures
 * without an external URL become a relative Markdown link to the capture.
 */
export function needsResponseTaskText(
  item: Pick<NeedsResponseItem, 'sender' | 'source' | 'contextLabel' | 'summary' | 'href' | 'savedPath'>,
  location: { dayFilePath: string; markdownBaseDir: string },
): { text: string; label: string; categoryText: string } {
  const sender = item.sender.trim().replace(/\s+/g, ' ')
  const source = item.source.trim().replace(/\s+/g, ' ') || 'message'
  const named = hasReadableName(sender)
  const context = compactContextLabel(item.contextLabel)
  const distinctContext = context && context.toLowerCase() !== sender.toLowerCase() ? context : ''
  const summary = truncateSummary(item.summary ?? '')
  const href = item.href?.trim()
  const webHref = href && /^https?:\/\/\S+$/i.test(href) ? href : null
  const savedRel = !webHref ? relativeSavedPath(item.savedPath, location.dayFilePath, location.markdownBaseDir) : null

  const mentionSource = !webHref && !savedRel && named
  const head = named ? (mentionSource ? `Reply to ${sender} on ${source}` : `Reply to ${sender}`) : `Reply on ${source}`
  const withContext = distinctContext ? `${head} (${distinctContext})` : head
  const label = summary
    ? `${withContext}: ${summary}`
    : !distinctContext && named && !mentionSource
      ? `${head} on ${source}`
      : withContext
  const categoryText = label.toLowerCase().includes(source.toLowerCase()) ? label : `${label} (${source})`

  if (webHref) return { text: `${label} - ${webHref}`, label, categoryText }
  if (savedRel) {
    const safeLabel = label.replaceAll('[', '(').replaceAll(']', ')')
    return { text: `[${safeLabel}](${savedRel})`, label, categoryText }
  }
  return { text: label, label, categoryText }
}

function parseRepeats(value: unknown): MoveRepeat[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_REPEATS) return null
  const repeats: MoveRepeat[] = []
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof (entry as { id?: unknown }).id !== 'string' ||
      !(entry as { id: string }).id ||
      typeof (entry as { version?: unknown }).version !== 'string' ||
      !(entry as { version: string }).version
    )
      return null
    repeats.push({ id: (entry as { id: string }).id, version: (entry as { version: string }).version })
  }
  return repeats
}

function actorLabel(item: Pick<NeedsResponseItem, 'sender' | 'source'>): string {
  const sender = item.sender.trim()
  return hasReadableName(sender) ? sender : item.source.trim() || 'message'
}

export function createNeedsResponseMoveRoutes(
  host: NeedsResponseHost,
  options: NeedsResponseMoveOptions,
  checkSameOrigin: (req: Request) => string | null,
): Hono {
  const app = new Hono()
  const operations = new Map<string, MoveOperation>()
  const categorize = options.categorize ?? categorizeItem
  const stateDir = options.stateDir ?? path.join(tmpdir(), `sky-day-${hash(options.timeDir)}`)

  const cleanup = () => {
    const now = performance.now()
    for (const [id, op] of operations) if (op.expires < now) operations.delete(id)
    while (operations.size > MAX_OPERATIONS) operations.delete(operations.keys().next().value!)
  }

  const withDayLocks = <T>(ymd: string, run: () => Promise<T>): Promise<T> =>
    withLock(path.join(stateDir, 'planning.lock'), () =>
      options.workstreams && isDay(ymd)
        ? withLock(path.join(options.workstreams.stateDir, `day-${ymd}.lock`), run)
        : run(),
    )

  app.onError((error, c) => c.json({ error: error.message }, error instanceof ItemEditError ? error.status : 500))

  app.post('/needs-response/move', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected a JSON request.' }, 400)
    }
    const body = await bodyOf(c)
    const repeats = parseRepeats(body?.repeats)
    if (
      !body ||
      typeof body.id !== 'string' ||
      !body.id ||
      typeof body.version !== 'string' ||
      !body.version ||
      (body.kind !== 'todos' && body.kind !== 'reminders') ||
      typeof body.requestId !== 'string' ||
      !UUID.test(body.requestId) ||
      (body.day !== undefined && (typeof body.day !== 'string' || !isDay(body.day))) ||
      repeats === null
    ) {
      return c.json({ error: 'Choose a conversation and destination (To-dos or Reminders).' }, 400)
    }

    const id = body.id
    const version = body.version
    const kind = body.kind as NeedsResponseMoveKind
    const requestId = body.requestId
    const ymd = (body.day as string | undefined) ?? options.defaultDay()
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)

    const canonicalRepeats = [...new Map(repeats.filter((r) => r.id !== id).map((r) => [r.id, r.version])).entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([rid, rver]) => ({ id: rid, version: rver }))
    const requestKey = JSON.stringify({ id, version, kind, ymd, repeats: canonicalRepeats })

    cleanup()
    const previous = operations.get(requestId)
    if (previous) {
      if (previous.request !== requestKey || previous.undone) {
        return c.json({ error: 'This request has already been used. Try again.' }, 409)
      }
      const [view, needsResponse] = await Promise.all([options.view(previous.day), host.list()])
      return c.json({
        view,
        needsResponse,
        undo: requestId,
        message: previous.message,
        kind: previous.kind,
        category: previous.category,
        text: previous.text,
        day: previous.day,
      } satisfies NeedsResponseMoveResult)
    }

    // Check the request and categorize outside the file lock so model latency never blocks day writes.
    const initialList = await host.list()
    const initialItem = initialList.items.find((entry) => entry.id === id)
    if (!initialItem || initialItem.version !== version) {
      return c.json(
        {
          error: 'This conversation changed or left Needs Response. Refresh to see the latest messages.',
          needsResponse: initialList,
        },
        409,
      )
    }
    const file = path.join(options.timeDir, dayFile(new PlainDate(ymd)))
    if (!options.allowSummarizedEdits?.() && (await hasDaySummary(file))) {
      return c.json(
        {
          error: 'This day has a saved summary. Remove its summary to edit tasks again.',
          view: await options.view(ymd),
          needsResponse: initialList,
        },
        409,
      )
    }

    const preview = needsResponseTaskText(initialItem, { dayFilePath: file, markdownBaseDir: options.markdownBaseDir })
    let category: ItemCategory = 'Professional'
    if (kind === 'todos') {
      try {
        const suggested = await categorize(preview.categoryText, c.req.raw.signal)
        if (suggested === 'Personal' || suggested === 'Professional') category = suggested
      } catch {
        // Missing credentials, an outage or an unusable answer falls back cleanly to Professional.
      }
    }

    return withDayLocks(ymd, async () => {
      cleanup()
      const existingOp = operations.get(requestId)
      if (existingOp) {
        if (existingOp.request !== requestKey || existingOp.undone) {
          return c.json({ error: 'This request has already been used. Try again.' }, 409)
        }
        const [view, needsResponse] = await Promise.all([options.view(existingOp.day), host.list()])
        return c.json({
          view,
          needsResponse,
          undo: requestId,
          message: existingOp.message,
          kind: existingOp.kind,
          category: existingOp.category,
          text: existingOp.text,
          day: existingOp.day,
        } satisfies NeedsResponseMoveResult)
      }

      const currentList = await host.list()
      const item = currentList.items.find((entry) => entry.id === id)
      if (!item || item.version !== version) {
        return c.json(
          {
            error: 'This conversation changed or left Needs Response. Refresh to see the latest messages.',
            needsResponse: currentList,
          },
          409,
        )
      }
      if (!options.allowSummarizedEdits?.() && (await hasDaySummary(file))) {
        return c.json(
          {
            error: 'This day has a saved summary. Remove its summary to edit tasks again.',
            view: await options.view(ymd),
            needsResponse: currentList,
          },
          409,
        )
      }

      const present = await exists(file)
      const dayContent = present
        ? await readTextFile(file)
        : DayDocument.createFutureDay(new PlainDate(ymd)).toMarkdown()
      const formatted = needsResponseTaskText(item, { dayFilePath: file, markdownBaseDir: options.markdownBaseDir })
      const result = addPlanItem(dayContent, { kind, text: formatted.text, category })
      const who = actorLabel(item)
      if (
        DayDocument.fromMarkdown(dayContent).lists.some(
          (list) => list.title === result.list && list.items.includes(result.raw),
        )
      ) {
        const where = kind === 'reminders' ? 'Reminders' : `${category} To-dos`
        return c.json(
          {
            error: `Already in ${where} — ${who} stayed in Needs Response.`,
            view: await options.view(ymd),
            needsResponse: currentList,
          },
          409,
        )
      }

      const before = present ? dayContent : undefined
      await writePlanningChanges([{ file, before, after: result.content }], options.writePlanning)

      const matchingRepeats = canonicalRepeats.filter((repeat) =>
        currentList.items.some((entry) => entry.id === repeat.id && entry.version === repeat.version),
      )
      const toDismiss = [{ id: item.id, version: item.version }, ...matchingRepeats]
      const dismissedIds: string[] = []
      let updatedList: NeedsResponseList = currentList
      try {
        for (const target of toDismiss) {
          updatedList = await host.dismiss(target.id, target.version, 'dismissed')
          dismissedIds.push(target.id)
        }
      } catch (error) {
        for (const dismissedId of dismissedIds) {
          await host.undismiss(dismissedId).catch(() => {})
        }
        await writePlanningChanges([{ file, before: result.content, after: before }], options.writePlanning).catch(
          () => {},
        )
        throw error
      }

      if (
        kind === 'reminders' &&
        options.reminderState &&
        (ymd === options.today().ymd || ymd === options.defaultDay())
      ) {
        await recordReminderCreated(options.reminderState.stateDir, [result.raw], options.reminderState.now(), {
          reset: true,
        })
      }

      const message = kind === 'reminders' ? `Moved to Reminders — ${who}` : `Moved to ${category} To-dos — ${who}`
      operations.set(requestId, {
        day: ymd,
        request: requestKey,
        file,
        before,
        after: result.content,
        list: result.list,
        raw: result.raw,
        dismissedIds,
        kind,
        category,
        text: formatted.label,
        message,
        expires: performance.now() + OPERATION_TTL_MS,
        undone: false,
      })

      return c.json({
        view: await options.view(ymd),
        needsResponse: updatedList,
        undo: requestId,
        message,
        kind,
        category,
        text: formatted.label,
        day: ymd,
      } satisfies NeedsResponseMoveResult)
    })
  })

  app.post('/needs-response/move/undo', async (c) => {
    const blocked = checkSameOrigin(c.req.raw)
    if (blocked) return c.json({ error: blocked }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected a JSON request.' }, 400)
    }
    const body = await bodyOf(c)
    cleanup()
    const operation = typeof body?.id === 'string' ? operations.get(body.id) : undefined
    if (!operation) return c.json({ error: 'This undo has expired.' }, 404)

    return withDayLocks(operation.day, async () => {
      if (operation.undone) {
        const [view, needsResponse] = await Promise.all([options.view(operation.day), host.list()])
        return c.json({ view, needsResponse })
      }
      if (!options.allowSummarizedEdits?.() && (await hasDaySummary(operation.file))) {
        return c.json(
          {
            error: 'This day has a saved summary. Remove its summary to edit tasks again.',
            view: await options.view(operation.day),
          },
          409,
        )
      }
      const current = await readOptional(operation.file)
      if (current === undefined) {
        return c.json({ error: 'The day file was removed. This move cannot be undone automatically.' }, 409)
      }
      let after = operation.before
      if (current !== operation.after) {
        const list = DayDocument.fromMarkdown(current).lists.find((entry) => entry.title === operation.list)
        if (!list?.items.includes(operation.raw)) {
          return c.json({ error: 'The moved item changed on the day. Review the day file before undoing.' }, 409)
        }
        const deletion = removePlanItem(current, operation.list, operation.raw)
        if (deletion.kind === 'missing') {
          return c.json({ error: 'The moved item changed on the day. Review the day file before undoing.' }, 409)
        }
        after = deletion.content
      }
      await writePlanningChanges([{ file: operation.file, before: current, after }], options.writePlanning)
      let needsResponse = await host.list()
      for (const dismissedId of operation.dismissedIds) {
        needsResponse = await host.undismiss(dismissedId)
      }
      operation.undone = true
      return c.json({ view: await options.view(operation.day), needsResponse })
    })
  })

  return app
}
