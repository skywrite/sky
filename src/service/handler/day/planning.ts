import * as path from 'node:path'
import { Hono } from 'hono'
import { ItemEditError } from '#lib/nbfs/listBlocks.ts'
import { writePlanningChanges as writeChanges, type PlanningChange as Change } from '#lib/nbfs/planningChanges.ts'
import { recordReminderCreated } from '#lib/nbfs/reminderState.ts'
import { readOptional } from '#lib/outbox/files.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { bodyOf, dayFileOf, type ItemRoutesOptions } from './itemContext.ts'
import {
  addPlanItem,
  moveItemMarkdown,
  nextEntries,
  removePlanItem,
  restorePlanItem,
  type NextEntry,
} from './planningText.ts'
import { normalizeDayTime, normalizeEntryLength, type DayPlanInput, type NextFile } from './planningTypes.ts'

const FILES: NextFile[] = ['next-professional.md', 'next-personal.md']
interface Added {
  file: string
  list: string
  raw: string
}
interface Removed {
  file: string
  list: string
  raw: string
  at: number
}
interface Operation {
  day: string
  request: string
  changes: Change[]
  added: Added[]
  removed: Removed[]
  message: string
  expires: number
  undone: boolean
}

class PlanningError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message)
  }
}

function inputOf(body: Record<string, unknown> | null): DayPlanInput | null {
  if (!body || !['todos', 'commitments', 'reminders', 'complete'].includes(String(body.kind))) return null
  if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 4000) return null
  // A composer adds one item. Newlines cannot introduce another list or metadata.
  const text = body.text.trim().replace(/\s+/g, ' ')
  const category = body.category ?? 'Professional'
  if (typeof category !== 'string' || !category.trim() || category.length > 80 || /[\r\n#]/.test(category)) return null
  const kind = body.kind as DayPlanInput['kind']
  const time = typeof body.time === 'string' ? normalizeDayTime(body.time) : null
  if (kind === 'commitments' || kind === 'complete') {
    if (!time) return null
  } else if (body.time !== undefined && body.time !== '') return null
  // Only a completed entry says how long it took.
  const length = typeof body.length === 'string' ? normalizeEntryLength(body.length) : null
  if (body.length !== undefined && body.length !== '' && (kind !== 'complete' || !length)) return null
  return { kind, text, category: category.trim(), ...(time ? { time } : {}), ...(length ? { length } : {}) }
}

export function createPlanningRoutes(options: ItemRoutesOptions): Hono {
  const app = new Hono()
  const operations = new Map<string, Operation>()
  const cleanup = () => {
    for (const [id, operation] of operations) if (operation.expires < performance.now()) operations.delete(id)
    while (operations.size > 200) operations.delete(operations.keys().next().value!)
  }
  const remember = (id: string, operation: Omit<Operation, 'expires' | 'undone'>) => {
    cleanup()
    operations.set(id, { ...operation, expires: performance.now() + 10 * 60_000, undone: false })
  }
  app.onError((error, c) =>
    c.json(
      { error: error.message },
      error instanceof PlanningError || error instanceof ItemEditError ? error.status : 500,
    ),
  )
  const readNext = async (content: string) => {
    const sources = new Map<string, string>()
    const entries: NextEntry[] = []
    for (const file of FILES) {
      const source = await readOptional(path.join(options.timeDir, file))
      if (source === undefined) continue
      sources.set(file, source)
      entries.push(...nextEntries(source, file, content))
    }
    return { sources, entries }
  }
  const nextItems = (entries: NextEntry[]) =>
    entries.map(({ raw: _raw, item: _item, at: _at, ...entry }) => ({
      ...entry,
      path: path.relative(options.markdownBaseDir, path.join(options.timeDir, entry.file)),
    }))

  app.get('/:ymd/item/next', async (c) => {
    const day = await dayFileOf(c, options, true)
    if (day instanceof Response) return day
    const { entries } = await readNext(day.content)
    return c.json({ items: nextItems(entries) })
  })

  app.post('/:ymd/item/next/delete', async (c) => {
    const body = await bodyOf(c)
    if (
      !body ||
      typeof body.id !== 'string' ||
      !body.id ||
      typeof body.requestId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(body.requestId)
    )
      return c.json({ error: 'Select a Next item to delete.' }, 400)
    const day = await dayFileOf(c, options, true)
    if (day instanceof Response) return day
    const request = JSON.stringify({ id: body.id })
    const requestId = body.requestId
    cleanup()
    const previous = operations.get(requestId)
    if (previous) {
      if (previous.day !== day.ymd || previous.request !== request || previous.undone)
        throw new PlanningError('This request has already been used. Try again.')
      return c.json({
        items: nextItems((await readNext(day.content)).entries),
        undo: requestId,
        message: previous.message,
      })
    }
    const { sources, entries } = await readNext(day.content)
    const entry = entries.find((item) => item.id === body.id)
    if (!entry) throw new PlanningError('This item changed in its Next list. Refresh and try again.')
    if (!entry.deletable) throw new PlanningError('Open the source to delete an item with notes.')
    const before = sources.get(entry.file)!
    const deletion = removePlanItem(before, entry.list, entry.raw, entry.at)
    if (deletion.kind === 'missing')
      throw new PlanningError('This item changed in its Next list. Refresh and try again.')
    const file = path.join(options.timeDir, entry.file)
    const changes: Change[] = [{ file, before, after: deletion.content }]
    await writeChanges(changes, options.writePlanning)
    const message = `Deleted — “${entry.text}”`
    remember(requestId, {
      day: day.ymd,
      request,
      changes,
      added: [],
      removed: [{ file, list: entry.list, raw: entry.raw, at: entry.at }],
      message,
    })
    return c.json({ items: nextItems((await readNext(day.content)).entries), undo: requestId, message })
  })

  app.post('/:ymd/item/add', async (c) => {
    const body = await bodyOf(c)
    const input = inputOf(body)
    if (!input || typeof body?.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.requestId))
      return c.json({ error: 'Enter text and a category. Timed to-dos and completed entries also need a time.' }, 400)
    const day = await dayFileOf(c, options, true)
    if (day instanceof Response) return day
    const id = body.requestId
    const request = JSON.stringify(input)
    cleanup()
    const previous = operations.get(id)
    if (previous) {
      if (previous.day !== day.ymd || previous.request !== request || previous.undone)
        throw new PlanningError('This request has already been used. Try again.')
      return c.json({ view: await options.view(day.ymd), undo: id, message: previous.message })
    }
    const result = addPlanItem(day.content, input)
    if (
      DayDocument.fromMarkdown(day.content).lists.some(
        (list) => list.title === result.list && list.items.includes(result.raw),
      )
    )
      throw new PlanningError('That item is already on this day.')
    const changes = [{ file: day.file, before: day.exists ? day.content : undefined, after: result.content }]
    await writeChanges(changes, options.writePlanning)
    if (input.kind === 'reminders' && options.reminderState && day.ymd === options.today().ymd) {
      await recordReminderCreated(options.reminderState.stateDir, [result.raw], options.reminderState.now(), {
        reset: true,
      })
    }
    const message =
      input.kind === 'complete'
        ? `Entry added at ${input.time}`
        : input.kind === 'commitments'
          ? `To-do added at ${input.time}`
          : input.kind === 'reminders'
            ? 'Reminder added'
            : 'To-do added'
    remember(id, {
      day: day.ymd,
      request,
      changes,
      added: [{ file: day.file, list: result.list, raw: result.raw }],
      removed: [],
      message,
    })
    return c.json({ view: await options.view(day.ymd), undo: id, message })
  })

  app.post('/:ymd/item/pull', async (c) => {
    const body = await bodyOf(c)
    if (
      !body ||
      !['todos', 'reminders'].includes(String(body.kind)) ||
      !Array.isArray(body.ids) ||
      body.ids.length === 0 ||
      body.ids.length > 100 ||
      !body.ids.every((id) => typeof id === 'string') ||
      typeof body.requestId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(body.requestId) ||
      body.time !== undefined
    )
      return c.json({ error: 'Select untimed Next items to move into To-dos or Reminders.' }, 400)
    const day = await dayFileOf(c, options, true)
    if (day instanceof Response) return day
    const request = JSON.stringify({ kind: body.kind, ids: [...new Set(body.ids)].sort() })
    const id = body.requestId
    cleanup()
    const previous = operations.get(id)
    if (previous) {
      if (previous.day !== day.ymd || previous.request !== request || previous.undone)
        throw new PlanningError('This request has already been used. Try again.')
      return c.json({ view: await options.view(day.ymd), undo: id, message: previous.message })
    }
    const { sources, entries } = await readNext(day.content)
    const selected = [...new Set(body.ids)].map((id) => entries.find((entry) => entry.id === id))
    if (selected.some((entry) => !entry || entry.already || entry.unavailable))
      throw new PlanningError('The lists changed. Review the items and select again.')
    let content = day.content
    const added: Added[] = []
    const removed: Removed[] = []
    const changedSources = new Map(sources)
    for (const entry of selected as NextEntry[]) {
      const file = path.join(options.timeDir, entry.file)
      const text = moveItemMarkdown(entry.item, sources.get(entry.file)!, file, day.file)
      const result = addPlanItem(content, { text, category: entry.category, kind: body.kind as 'todos' | 'reminders' })
      if (
        DayDocument.fromMarkdown(content).lists.some(
          (list) => list.title === result.list && list.items.includes(result.raw),
        )
      )
        throw new PlanningError('The selection includes the same item more than once.')
      const deletion = removePlanItem(changedSources.get(entry.file)!, entry.list, entry.raw)
      if (deletion.kind === 'missing')
        throw new PlanningError('An item changed in its Next list. Refresh and try again.')
      changedSources.set(entry.file, deletion.content)
      content = result.content
      added.push({ file: day.file, list: result.list, raw: result.raw })
      removed.push({ file, list: entry.list, raw: entry.raw, at: entry.at })
    }
    const changes: Change[] = []
    if (content !== day.content)
      changes.push({ file: day.file, before: day.exists ? day.content : undefined, after: content })
    for (const [name, after] of changedSources) {
      const before = sources.get(name)!
      if (before !== after) changes.push({ file: path.join(options.timeDir, name), before, after })
    }
    await writeChanges(changes, options.writePlanning)
    if (body.kind === 'reminders' && options.reminderState && day.ymd === options.today().ymd) {
      await recordReminderCreated(
        options.reminderState.stateDir,
        added.map((entry) => entry.raw),
        options.reminderState.now(),
        { reset: true },
      )
    }
    const message = `Moved ${added.length} ${added.length === 1 ? 'item' : 'items'} to the day`
    remember(id, { day: day.ymd, request, changes, added, removed, message })
    return c.json({ view: await options.view(day.ymd), undo: id, message })
  })

  app.post('/:ymd/item/undo', async (c) => {
    const body = await bodyOf(c)
    cleanup()
    const operation = typeof body?.id === 'string' ? operations.get(body.id) : undefined
    if (!operation || operation.day !== c.req.param('ymd')) throw new PlanningError('This undo has expired.', 404)
    const day = await dayFileOf(c, options, true)
    if (day instanceof Response) return day
    if (operation.undone) return c.json(await options.view(day.ymd))
    const changes: Change[] = []
    for (const change of operation.changes) {
      const current = await readOptional(change.file)
      if (current === undefined) throw new PlanningError('A file was removed. The move cannot be undone automatically.')
      let after = change.before
      if (current !== change.after) {
        after = current
        if (operation.added.some((item) => item.file === change.file)) {
          for (const item of operation.added.filter((item) => item.file === change.file)) {
            const list = DayDocument.fromMarkdown(after).lists.find((list) => list.title === item.list)
            if (!list?.items.includes(item.raw))
              throw new PlanningError('An added item changed. The move cannot be undone automatically.')
            const deletion = removePlanItem(after, item.list, item.raw)
            if (deletion.kind === 'missing') throw new PlanningError('An added item changed. Refresh the day.')
            after = deletion.content
          }
        } else {
          for (const item of operation.removed
            .filter((item) => item.file === change.file)
            .sort((a, b) => a.at - b.at)) {
            const original = moveItemMarkdown(item.raw, change.before!, change.file, change.file)
            if (original !== moveItemMarkdown(item.raw, current, change.file, change.file))
              throw new PlanningError('A source link changed. Open the source before undoing.')
            const restored = restorePlanItem(after, item.list, item.raw, item.at)
            if (restored.kind === 'missing')
              throw new PlanningError('A source list changed. The move cannot be undone automatically.')
            if (restored.kind === 'written') after = restored.content
          }
        }
      }
      changes.push({ file: change.file, before: current, after })
    }
    // Restore sources before removing the day's copies.
    await writeChanges(changes.reverse(), options.writePlanning)
    operation.undone = true
    return c.json(await options.view(day.ymd))
  })
  return app
}
