/**
 * A personal moment written or captured on a day's page, `/<ymd>/moments/<slug>`.
 * Its first save files it under `actions/moments/` and adds a line in `Personal Complete`
 * (or `Professional Complete` if switched). Later saves go through the document API.
 */

import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Hono, type MiddlewareHandler } from 'hono'
import { enrichMomentTags, type MomentTagEnricher } from '#commands/all/moment/lib/enrichTags.ts'
import { DayDirFileWriter, writeDayItems } from '#lib/nbfs/mod.ts'
import type { TagCount } from '#lib/notebook/enrich/corpus.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import slugify from '#lib/string/slugify.ts'
import { exists } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import MomentDocument from '#shared/models/Moment/mod.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import { actionKindRel, dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { stringify } from '#shared/yaml/stringify/mod.ts'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { readMarkdownContent } from '../markdown-preview/content.ts'
import isDay from './isDay.ts'
import { bodyOf } from './itemContext.ts'

export type MomentCategory = 'Personal' | 'Professional'

export interface MomentRoutesOptions {
  timeDir: string
  /** The notebook root the answers' paths are relative to, as the document API reads them */
  markdownBaseDir: string
  /** Where the day page keeps its planning lock; a temporary folder per notebook without one */
  stateDir?: string
  /** Where the lock every day writer shares lives, beside the workstreams' state */
  dayLockDir?: string
  /** The notebook clock: a moment is written at its time, hours past 24 included */
  clock: () => ZonedDateTime | null
  /** Live notebook tag vocabulary for closed-menu tag enrichment. */
  tagMenu?: () => TagCount[]
  /** Test seam overriding tag enrichment. */
  enrichTags?: MomentTagEnricher
}

const MAX_MOMENT_LENGTH = 1_000_000
const BLANK_PAGE = 'new'

export function createMomentRoutes(options: MomentRoutesOptions): Hono {
  const app = new Hono()

  const guard: MiddlewareHandler = async (c, next) => {
    if (c.req.method === 'GET') return next()
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ error: 'Open the day from the Sky app.' }, 403)
    if (!c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ error: 'Expected a JSON request.' }, 400)
    await next()
  }
  app.use('/:ymd/moments', guard)
  app.use('/:ymd/moments/*', guard)

  // First save: create the file under actions/moments/ and list it on the day.
  // Supports `allowEmpty: true` so dropping photos onto a blank moment creates the file immediately.
  app.post('/:ymd/moments', async (c) => {
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    const body = await bodyOf(c)
    const rawContent = typeof body?.content === 'string' ? body.content : ''
    const allowEmpty = body?.allowEmpty === true
    const fallbackTitle =
      typeof body?.title === 'string' && body.title.trim() ? body.title.replace(/[\r\n]+/g, ' ').trim() : 'Moment'
    const category = categoryOf(body?.category) ?? 'Personal'

    if (!allowEmpty && !rawContent.trim()) {
      return c.json({ error: 'Add a title, a note, or a photo to save this moment.' }, 400)
    }
    if (rawContent.length > MAX_MOMENT_LENGTH) {
      return c.json({ error: 'This moment is too long to save in one page.' }, 413)
    }

    const day = new PlainDate(ymd)
    const time = (options.clock() ?? new ZonedDateTime()).time
    const content = rawContent.trim() ? rawContent : `---\ntype: Moment\n---\n\n# ${fallbackTitle}\n`
    const title = momentTitle(content, fallbackTitle)
    const writer = new DayDirFileWriter(day, options.timeDir)
    const relative = await writer.write(
      `${actionKindRel('moment')}/${momentFileStem(title)}.md`,
      stampMoment(content, title, ymd, time),
    )
    const file = path.join(writer.fullDir, relative)

    let problem: string | null = null
    try {
      await withDayLock(options, ymd, () =>
        writeDayItems(day, `${category} Complete`, dayLine(time, title, relative), { timeDir: options.timeDir }),
      )
    } catch (error) {
      problem = `The moment is saved, but the day could not list it: ${(error as Error).message}`
    }
    const saved = await readMarkdownContent(file)
    return c.json(
      {
        path: path.relative(options.markdownBaseDir, file),
        slug: path.basename(relative, '.md'),
        content: saved.content,
        version: saved.version,
        category,
        problem,
      },
      201,
    )
  })

  // Lookup a moment by slug: where it lives and which Complete list names it.
  app.get('/:ymd/moments/:slug', async (c) => {
    const ymd = c.req.param('ymd')
    const slug = c.req.param('slug')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    if (!isMomentName(slug)) return c.json({ error: 'That is not a moment’s name.' }, 400)
    const day = new PlainDate(ymd)
    const file = momentFile(options, day, slug)
    if (!(await exists(file))) return c.json({ error: `There is no moment called ${slug} on ${day.dayLong}.` }, 404)
    const content = (await readOptional(path.join(options.timeDir, dayFile(day)))) ?? ''
    return c.json({
      path: path.relative(options.markdownBaseDir, file),
      slug,
      category: momentLine(content, momentDayPath(slug))?.category ?? 'Personal',
    })
  })

  // Move the moment's line between Personal Complete and Professional Complete.
  app.put('/:ymd/moments/:slug/category', async (c) => {
    const ymd = c.req.param('ymd')
    const slug = c.req.param('slug')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    if (!isMomentName(slug)) return c.json({ error: 'That is not a moment’s name.' }, 400)
    const category = categoryOf((await bodyOf(c))?.category)
    if (!category) return c.json({ error: 'Choose Personal or Professional for the moment.' }, 400)
    const day = new PlainDate(ymd)
    const file = momentFile(options, day, slug)
    if (!(await exists(file))) return c.json({ error: `There is no moment called ${slug} on ${day.dayLong}.` }, 404)
    const target = `${category} Complete`
    await withDayLock(options, ymd, async () => {
      const dayPath = path.join(options.timeDir, dayFile(day))
      const content = (await readOptional(dayPath)) ?? ''
      const line = momentLine(content, momentDayPath(slug))
      if (line?.list === target) return
      let raw = line?.raw
      let removedBefore: string | null = null
      if (line) {
        const removed = DayDocument.deleteItem(content, line.list, line.raw)
        if (removed.kind === 'written') {
          removedBefore = content
          await atomicWrite(dayPath, removed.content)
        }
      } else {
        const doc = await readMarkdownContent(file)
        raw = dayLine(
          momentWhen(doc.content) ?? (options.clock() ?? new ZonedDateTime()).time,
          momentTitle(doc.content),
          momentDayPath(slug),
        )
      }
      try {
        await writeDayItems(day, target, raw!, { timeDir: options.timeDir })
      } catch (err) {
        if (removedBefore !== null) await atomicWrite(dayPath, removedBefore).catch(() => {})
        throw err
      }
    })
    return c.json({ category })
  })

  // Suggest closed-menu notebook tags from the saved moment's title, date, place, people, note, and photo captions.
  app.post('/:ymd/moments/:slug/enrich-tags', async (c) => {
    const ymd = c.req.param('ymd')
    const slug = c.req.param('slug')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    if (!isMomentName(slug)) return c.json({ error: 'That is not a moment’s name.' }, 400)
    const day = new PlainDate(ymd)
    const file = momentFile(options, day, slug)
    if (!(await exists(file))) return c.json({ error: `There is no moment called ${slug} on ${day.dayLong}.` }, 404)

    const saved = await readMarkdownContent(file)
    const parsed = MomentDocument.fromMarkdown(saved.content)
    const summary = parsed.summary || momentTitle(saved.content)
    const parsedWhen = parsed.when
    const fallbackTime = momentWhen(saved.content)
    let when: PlainDateTime | undefined = parsedWhen?.datetime
    if (!when && fallbackTime) {
      try {
        when = new PlainDateTime(`${ymd} ${fallbackTime}`)
      } catch {
        when = undefined
      }
    }
    const endWhen = parsedWhen?.end ?? undefined
    const proseBody = parsed.markdown.replace(/^#[ \t]+.*(?:\r?\n|$)/m, '').trim()
    const items = parsed.attachments.map((entry) => ({
      caption: entry.caption,
      rel: entry.rel,
      sceneSummary: entry.caption ? undefined : readableAttachmentStem(entry.file),
    }))
    const enricher =
      options.enrichTags ?? ((enrichInput) => enrichMomentTags(enrichInput, { tagMenu: options.tagMenu }))
    const rawTags = await enricher({
      summary,
      when,
      endWhen,
      where: parsed.where,
      who: parsed.who,
      body: proseBody || undefined,
      items,
    }).catch(() => undefined)
    const tags = rawTags ? [...TagSet.fromString(rawTags)] : []
    return c.json({ tags })
  })

  return app
}

function readableAttachmentStem(file: string): string | undefined {
  const base = path.posix.basename(file)
  const stem = base
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{4}-\d{2}-\d{2}(?:[_-]\d{2}-?\d{2}(?:\d{2})?)?[_-]?/, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  if (!stem || /^(?:IMG|DSC|DSCF|DSCN|PXL|MVIMG|VID|MOV|DCIM)[-_ ]?\d+$/i.test(stem)) return undefined
  return stem
}

function categoryOf(value: unknown): MomentCategory | null {
  return value === 'Personal' || value === 'Professional' ? value : null
}

function isMomentName(slug: string): boolean {
  return (
    slug.length > 0 &&
    slug.length <= 200 &&
    slug !== '_api' &&
    !slug.includes('/') &&
    !slug.includes('\\') &&
    !slug.startsWith('.') &&
    !/[\u0000-\u001f\u007f]/.test(slug)
  )
}

function momentFile(options: MomentRoutesOptions, day: PlainDate, slug: string): string {
  return path.join(options.timeDir, dayDir(day), momentDayPath(slug))
}

function momentDayPath(slug: string): string {
  return `${actionKindRel('moment')}/${slug}.md`
}

function withDayLock<T>(options: MomentRoutesOptions, ymd: string, run: () => Promise<T>): Promise<T> {
  const stateDir = options.stateDir ?? path.join(tmpdir(), `sky-day-${hash(options.timeDir)}`)
  return withLock(path.join(stateDir, 'planning.lock'), () =>
    options.dayLockDir ? withLock(path.join(options.dayLockDir, `day-${ymd}.lock`), run) : run(),
  )
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export function momentTitle(content: string, fallback = 'Moment'): string {
  const body = content.replace(FRONTMATTER, '')
  const heading = body.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]
  const fromHeading = heading ? plainWords(heading) : ''
  if (fromHeading) return fromHeading
  const line = body
    .split(/\r?\n/)
    .map((text) => plainWords(text.replace(/^\s*(?:#+|[-*+]\s+\[[ xX]\]|[-*+>]|\d+[.)])\s*/, '')))
    .find((text) => text.length > 0)
  if (!line) return fallback
  const words = line.split(/\s+/)
  return words.length > 8 ? `${words.slice(0, 8).join(' ')}…` : line
}

function plainWords(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|==|[*_`])/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Moments live inside `time/<week>/<day>/actions/moments/`, so the directory carries the date and
 * filenames stay readable `<Slug>.md` (matching day notes). Reserve `new` and `_api` URL segments.
 */
export function momentFileStem(title: string): string {
  const stem = slugify(title.replace(/…$/, ''), { suggestedLength: 50, preserveCase: true }) || 'Moment'
  const lower = stem.toLowerCase()
  return lower === BLANK_PAGE || lower === '_api' ? `${stem}-Moment` : stem
}

export function stampMoment(content: string, title: string, ymd: string, time: string): string {
  const match = content.match(FRONTMATTER)
  const lines = match ? match[1]!.split(/\r?\n/).filter((line) => line.trim() !== '') : []
  const keyOf = (line: string) => line.match(/^([A-Za-z_][\w-]*):/)?.[1]
  const filled = (key: string) => lines.some((line) => keyOf(line) === key && line.slice(key.length + 1).trim() !== '')
  const stamped = [
    filled('summary') ? null : stringify({ summary: title }).trimEnd(),
    filled('when') ? null : `when: ${ymd} ${time}`,
    filled('type') ? null : 'type: Moment',
  ].filter((line): line is string => line !== null)
  const kept = lines.filter((line) => {
    const key = keyOf(line)
    return !(key && ['summary', 'when', 'type'].includes(key) && !filled(key))
  })
  const body = (match ? content.slice(match[0].length) : content).replace(/^(\r?\n)+/, '')
  const ensuredBody = body.trim() && !/^#+\s*$/.test(body.trim()) ? body : `# ${title}\n`
  return `---\n${[...stamped, ...kept].join('\n')}\n---\n\n${ensuredBody}`
}

function momentWhen(content: string): string | null {
  const match = content.match(FRONTMATTER)?.[1]?.match(/^when:\s*['"]?(?:\d{4}-\d{2}-\d{2}\s+)?(\d{1,2}:\d{2})/m)
  return match?.[1] ?? null
}

function dayLine(time: string, title: string, dayPath: string): string {
  return `${time} > Moment -> [${title.replace(/([[\]\\])/g, '\\$1')}](${dayPath})`
}

export function momentLine(
  content: string,
  dayPath: string,
): { list: string; raw: string; category: MomentCategory } | null {
  let list: string | null = null
  for (const line of content.split(/\r?\n/)) {
    const heading = line.match(/^#{2,6}\s+(.+?)\s*$/)
    if (heading) {
      list = heading[1]!
      continue
    }
    const category = list?.match(/^(Personal|Professional) Complete$/)?.[1] as MomentCategory | undefined
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/)
    if (category && bullet && bullet[1]!.includes(`](${dayPath})`)) return { list: list!, raw: bullet[1]!, category }
  }
  return null
}
