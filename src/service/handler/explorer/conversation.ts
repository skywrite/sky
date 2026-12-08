/**
 * A message file, read for its page: who is in it, where it happened, and
 * each message as it was said. Nothing here changes a file.
 *
 * A Slack or email thread that runs over several days is filed a day at a
 * time, each day's file naming the one before it in `previous:`. The page
 * reads the whole thread, oldest day first. A messenger chat is filed a day
 * at a time too, but it never ends: its page is the one day, and the days
 * around it are links.
 */

import * as path from 'node:path'
import { Marked } from 'marked'
import { parseAttachments } from '#shared/models/Markdown/Document/attachment.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { parseSlackConversation, type SlackConversation } from '#shared/models/Message/slack/parse.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { readMarkdownContent } from '../markdown-preview/content.ts'
import { resolveMarkdownPreviewRequest, toNotebookRelativePath } from '../markdown-preview/request.ts'
import { type PeopleIndex, profileHref, type ProfileSummary } from '../people/types.ts'
import { type ConversationSoundOptions, isRecording, soundHref } from './conversationSound.ts'
import { explorerHref } from './mod.ts'

export interface ConversationPerson {
  name: string
  /** The profile page, when the name resolves to one */
  href?: string
  title?: string
  org?: string
}

export interface ConversationRef {
  label: string
  href?: string
}

export interface ConversationFile {
  name: string
  href: string
}

export interface ConversationSound {
  /** The recording in a form a browser plays */
  src: string
  /** The file as it was saved */
  href: string
}

export interface ConversationMessage {
  /** The message's anchor on the page */
  id: string
  /** YYYY-MM-DD as its heading gives it; a late night can belong to the day before */
  date: string
  /** HH:MM as written, so an hour past 24 stays one */
  time: string
  author: string
  /** The notebook's owner wrote it */
  mine: boolean
  /** The author's profile page, when the name resolves to one */
  href?: string
  /** A voice note, with its length when the file gives one */
  voice?: { length: string | null }
  /** The recordings the message is, in the order they were sent, when the file says which they are */
  sounds?: ConversationSound[]
  html: string
}

export interface ConversationDay {
  /** YYYY-MM-DD, from the day folder */
  day: string
  /** The day's file, notebook-relative */
  path: string
  /** The same page, opened on this day */
  href: string
  /** The file's own `summary:` */
  summary: string | null
  /** What the file holds apart from its messages, as HTML; '' for nothing */
  lead: string
  messages: ConversationMessage[]
  files: ConversationFile[]
}

export interface ConversationNeighbor {
  /** YYYY-MM-DD */
  day: string
  href: string
  title: string
}

export interface ConversationView {
  /** The file the page was opened on */
  path: string
  title: string
  /** Named for the people in it, as a direct conversation is; a thread is named for its subject */
  direct: boolean
  /** `medium:` as written */
  medium: string
  /** The Slack channel, for a thread in one */
  channel: string | null
  /** Where it can be opened in its own app: the opened day's link, else the first one a day of the thread carries */
  link: string | null
  people: ConversationPerson[]
  /** `rel:` resolved, across every day: organizations, projects, people */
  about: ConversationRef[]
  tags: string[]
  /** Oldest first: every day of a thread, or a chat's one day */
  days: ConversationDay[]
  /** A chat's days before this one, nearest first */
  earlier: ConversationNeighbor[]
  /** A chat's days after this one, nearest first */
  later: ConversationNeighbor[]
}

export interface ConversationViewOptions {
  /** Where the days live: a day and a slug become `<day folder>/actions/messages/<slug>.md` */
  timeDir: string
  /** The notebook's index; null before it is built */
  store: () => MarkdownStore | null
  /** The people pages' index, for a profile's route; null when the pages are off */
  profiles: () => { index(): Promise<PeopleIndex> } | null
  /** The owner's names, which tell their messages from everyone else's; without them no message is marked theirs */
  ownerNames?: () => Promise<string[]>
  /** The owner's email addresses, which an email capture writes in place of a name */
  ownerAddresses?: () => Promise<string[]>
  /** Where the recordings are kept; without it a voice note is named but cannot be played */
  sound?: ConversationSoundOptions
}

const NEIGHBORS_SHOWN = 5

/** The file's name without its extension: its slug under its day. */
export function messageSlug(relativePath: string): string {
  return (relativePath.split('/').pop() ?? '').replace(/\.md$/, '')
}

/** A saved conversation: a markdown file in a day's `actions/messages/`. */
export function isMessagePath(relativePath: string): boolean {
  return /(^|\/)actions\/messages\/[^/]+\.md$/.test(relativePath)
}

/**
 * The conversation's page, `/<day>/messages/<slug>`; null for a file that is
 * not a message under a day. The explorer keeps showing the file as written.
 */
export function messageHref(relativePath: string): string | null {
  if (!isMessagePath(relativePath)) return null
  const time = parseTimePath(relativePath)
  if (time?.kind !== 'day') return null
  return `/${time.date.toString()}/messages/${encodeURIComponent(messageSlug(relativePath))}`
}

/** A day and a slug as the file's path, relative to the notebook. */
export function messagePathOf(day: string, slug: string, timeDir: string, base: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[^/\\]+$/.test(slug) || slug.startsWith('.')) return null
  const file = path.join(timeDir, dayDir(day), 'actions', 'messages', `${slug}.md`)
  return toNotebookRelativePath(base, file)
}

// --- which files are one conversation -----------------------------------------------------

/** A message file as the index holds it. */
export interface FiledMessage {
  /** Notebook-relative */
  path: string
  absolute: string
  /** YYYY-MM-DD */
  day: string
  yaml: Record<string, unknown>
}

export interface ConversationIndex {
  byPath: Map<string, FiledMessage>
  /** The files that share a `follow:`, a `threadId:` or a `chat:` */
  byKey: Map<string, FiledMessage[]>
  /** A file's `previous:`, resolved to the file it names */
  before: Map<string, string>
  /** The files that name a file as their `previous:` */
  after: Map<string, string[]>
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** The keys under which a file is filed with the rest of its conversation. */
function keysOf(yaml: Record<string, unknown>): string[] {
  return (['follow', 'threadId', 'chat'] as const)
    .filter((key) => typeof yaml[key] === 'string' || typeof yaml[key] === 'number')
    .map((key) => `${key}:${String(yaml[key]).trim()}`)
    .filter((key) => !key.endsWith(':'))
}

const indexCache = new WeakMap<MarkdownStore, { version: number; index: ConversationIndex }>()

/** Every message file and what links it to the others, built once per store version. */
export function conversationIndex(store: MarkdownStore, base: string): ConversationIndex {
  const cached = indexCache.get(store)
  if (cached && cached.version === store.version) return cached.index
  const index: ConversationIndex = { byPath: new Map(), byKey: new Map(), before: new Map(), after: new Map() }
  const previous: Array<{ from: FiledMessage; ref: string }> = []
  for (const absolute of store.time.paths) {
    const relative = toNotebookRelativePath(base, absolute)
    if (!isMessagePath(relative)) continue
    const time = parseTimePath(relative)
    const doc = store.time.findByPath(absolute)
    if (time?.kind !== 'day' || !doc) continue
    const filed: FiledMessage = { path: relative, absolute, day: time.date.toString(), yaml: doc.yaml }
    index.byPath.set(relative, filed)
    for (const key of keysOf(doc.yaml)) {
      const list = index.byKey.get(key) ?? []
      index.byKey.set(key, list)
      list.push(filed)
    }
    const ref = text(doc.yaml['previous'])
    if (ref) previous.push({ from: filed, ref })
  }
  for (const { from, ref } of previous) {
    const [year, month] = from.day.split('-').map(Number)
    const target = store.time.resolveRef(ref, { year, month })
    if (!target) continue
    const relative = toNotebookRelativePath(base, target.path)
    if (relative === from.path || !index.byPath.has(relative)) continue
    index.before.set(from.path, relative)
    const list = index.after.get(relative) ?? []
    index.after.set(relative, list)
    list.push(from.path)
  }
  indexCache.set(store, { version: store.version, index })
  return index
}

/** Slack and email threads start and end, so their days read as one page; a messenger chat does not. */
export function joinsDays(medium: unknown): boolean {
  const name = text(medium).toLowerCase()
  return name.startsWith('slack') || name === 'email' || name === 'gmail'
}

const startOf = (filed: FiledMessage) => `${filed.day} ${String(filed.yaml['when'] ?? '')} ${filed.path}`

/**
 * Every file linked to this one, oldest first, this one included: the files
 * its `previous:` chain reaches in either direction, and the files that
 * share its `follow:`, `threadId:` or `chat:`. A thread never crosses into a
 * chat, nor a chat into a thread.
 */
export function linkedFiles(index: ConversationIndex, start: FiledMessage): FiledMessage[] {
  const joined = joinsDays(start.yaml['medium'])
  const found = new Map<string, FiledMessage>([[start.path, start]])
  const queue = [start]
  while (queue.length > 0) {
    const at = queue.pop()!
    const paths = [
      ...keysOf(at.yaml).flatMap((key) => (index.byKey.get(key) ?? []).map((filed) => filed.path)),
      ...(index.after.get(at.path) ?? []),
      ...(index.before.has(at.path) ? [index.before.get(at.path)!] : []),
    ]
    for (const other of paths) {
      const filed = index.byPath.get(other)
      if (!filed || found.has(other) || joinsDays(filed.yaml['medium']) !== joined) continue
      found.set(other, filed)
      queue.push(filed)
    }
  }
  return [...found.values()].sort((a, b) => startOf(a).localeCompare(startOf(b)))
}

// --- a file's messages ---------------------------------------------------------------------

const COMMENT = /<!--[\s\S]*?-->/g

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** A path segment as written in markdown, percent-encoded or not, as the name on disk. */
function decodeSegment(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** A relative link or image, as the notebook path it names from the document's folder. */
function resolveBeside(relativePath: string, src: string): string[] {
  const parts = relativePath.split('/').slice(0, -1)
  for (const part of src.split(/[?#]/)[0]!.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(decodeSegment(part))
  }
  return parts
}

/** The file route for a file named beside a document, as the Details column links an attachment. */
export function fileHrefBeside(relativePath: string, name: string): string {
  const context = name.includes('/') ? `?document=${encodeURIComponent(relativePath)}` : ''
  return `/docs/_api/file/${resolveBeside(relativePath, name).map(encodeURIComponent).join('/')}${context}`
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i

/** Where a link in a message leads: a web address as written, a notebook document in the explorer, a file by the file route. */
function linkTarget(href: string, relativePath: string, files: ReadonlyMap<string, string>): string | null {
  if (href.startsWith('#')) return files.get(decodeSegment(href.slice(1))) ?? null
  if (SCHEME.test(href)) return /^(?:https?:|mailto:|tel:)/i.test(href) ? href : null
  if (href.startsWith('/')) return href
  if (/\.md(?:#.*)?$/i.test(href)) return explorerHref(resolveBeside(relativePath, href).join('/'))
  return fileHrefBeside(relativePath, href)
}

/**
 * A file's messages as HTML. What other people wrote is text: saved HTML is
 * shown, never run, a link leads only to the web, the notebook or a file, and
 * a picture is drawn only when it is a file kept with the notebook.
 */
function proseOf(relativePath: string, files: ReadonlyMap<string, string>): (markdown: string) => string {
  const prose = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html: ({ text: raw }) => escapeHtml(raw),
      link({ href, text: label, tokens }) {
        const inner = tokens ? this.parser.parseInline(tokens) : escapeHtml(label)
        const target = linkTarget(href, relativePath, files)
        if (!target) return inner
        // The web and a file open beside the page; the notebook's own pages turn it.
        const outside =
          SCHEME.test(target) || target.startsWith('/docs/_api/file/') ? ' target="_blank" rel="noreferrer"' : ''
        return `<a href="${escapeHtml(target)}"${outside}>${inner}</a>`
      },
      image({ href, text: alt }) {
        if (SCHEME.test(href) || href.startsWith('/')) return escapeHtml(alt || href)
        return `<img src="${escapeHtml(fileHrefBeside(relativePath, href))}" alt="${escapeHtml(alt)}" loading="lazy">`
      },
    },
  })
  return (markdown) => (prose.parse(markdown.replace(COMMENT, '').trim(), { async: false }) as string).trim()
}

/** `**Jane Doe** (voice note, 1:10)` as the name and the note. */
export function readAuthor(heading: string): { author: string; voice?: { length: string | null } } {
  const match = /^\*\*(.+?)\*\*\s*(?:\((voice (?:note|memo))(?:,\s*([\d:]+))?\))?\s*$/i.exec(heading.trim())
  if (!match) return { author: heading.replace(/\*\*/g, '').trim() }
  return { author: match[1]!.trim(), ...(match[2] ? { voice: { length: match[3] ?? null } } : {}) }
}

const NO_MESSAGES: SlackConversation = { markdown: '', format: 'legacy', sections: [], messages: [], attachments: [] }

/** A body's messages; a body the reader cannot place is shown whole, as the file's own words, never refused. */
function readMessages(body: string): SlackConversation {
  try {
    return parseSlackConversation(body)
  } catch {
    return NO_MESSAGES
  }
}

/** What a file holds apart from its messages and its attachments: its own notes, without the title line. */
function leadOf(body: string, parsed: SlackConversation): string {
  const cuts: Array<[number, number]> = parsed.messages.map((message) => [message.start, message.end])
  for (const section of parsed.sections) {
    if (section.level === 1) cuts.push([section.headingStart, section.bodyStart])
    else if (section.level === 2 && /^Attachments(?:\s+\(\d+\))?$/i.test(section.heading))
      cuts.push([section.start, section.end])
    else if (section.level === 2 && /^Conversation$/i.test(section.heading))
      cuts.push([section.start, section.bodyStart])
  }
  cuts.sort((a, b) => a[0] - b[0])
  let lead = ''
  let at = 0
  for (const [start, end] of cuts) {
    if (start > at) lead += body.slice(at, start)
    at = Math.max(at, end)
  }
  return (lead + body.slice(at)).replace(COMMENT, '').trim()
}

/** A Slack file's attachment entries: each one's anchor and where its original is. */
function slackFiles(
  parsed: SlackConversation,
  relativePath: string,
): Array<{ id?: string; local?: string } & ConversationFile> {
  const out: Array<{ id?: string; local?: string } & ConversationFile> = []
  for (const attachment of parsed.attachments) {
    const original = /\[Original file\]\((?:<([^>]+)>|([^)\s]+))\)/.exec(attachment.body)
    const src = original?.[1] ?? original?.[2]
    if (!src) continue
    const href = SCHEME.test(src) ? (/^https?:/i.test(src) ? src : null) : fileHrefBeside(relativePath, src)
    if (href) out.push({ id: attachment.id, name: attachment.name, href, ...(SCHEME.test(src) ? {} : { local: src }) })
  }
  return out
}

interface Owner {
  /** Lowercased names and addresses */
  is: (name: string) => boolean
}

/** A messenger capture's words for a voice note, and its line for a file it kept. */
const SPOKEN = /^🎤 /gm
const KEPT_FILE = /^📎 (.+)$/gm
/** A Slack voice memo's words carry the id of the file they were heard from. */
const SLACK_MEMO = /<!-- voice-memo-transcript:([a-zA-Z0-9_-]+) -->/g

/**
 * Which recordings each message is, as the document names them. A messenger
 * file lists what it kept in `attachments:`, in the order it arrived: a file
 * a message names after 📎 is that message's, and the recordings left over
 * are the voice notes whose words follow 🎤, in the same order. When those
 * two counts differ a recording was not kept and nothing says which, so none
 * is guessed. A Slack voice memo's words name their file by its id.
 */
export function recordingsOf(bodies: string[], kept: string[], slackLocal: ReadonlyMap<string, string>): string[][] {
  const clipsOf = (body: string) => [...body.matchAll(KEPT_FILE)].map((match) => match[1]!.trim())
  const named = new Set(bodies.flatMap(clipsOf))
  const spoken = kept.filter((file) => !named.has(file) && isRecording(file))
  const said = bodies.map((body) => [...body.matchAll(SPOKEN)].length)
  const certain = said.reduce((sum, count) => sum + count, 0) === spoken.length
  let next = 0
  return bodies.map((body, at) => [
    ...clipsOf(body).filter((name) => kept.includes(name) && isRecording(name)),
    ...(certain ? spoken.slice(next, (next += said[at]!)) : []),
    ...[...body.matchAll(SLACK_MEMO)].flatMap((match) => slackLocal.get(match[1]!) ?? []),
  ])
}

/** A message's words without the marks that only say a recording is there: the page plays the recording instead. */
function withoutRecordingMarks(body: string, recordings: string[]): string {
  if (recordings.length === 0) return body
  return body
    .replace(SPOKEN, '')
    .replace(KEPT_FILE, (line, name: string) => (recordings.includes(name.trim()) ? '' : line))
}

/** One day's file as the page shows it. */
export function readDay(
  filed: Pick<FiledMessage, 'path' | 'day'>,
  content: string,
  reader: {
    owner: Owner
    profileOf: (name: string) => string | undefined
    /** Whether recordings can be played from here */
    sounds: boolean
  },
): ConversationDay & { yaml: Record<string, unknown> } {
  const { owner, profileOf } = reader
  const doc = Document.fromMarkdown(content)
  const body = doc.markdown
  const parsed = readMessages(body)
  const attached = slackFiles(parsed, filed.path)
  // A message names a Slack file by its anchor under Attachments; the page links the file itself.
  const render = proseOf(filed.path, new Map(attached.filter((file) => file.id).map((file) => [file.id!, file.href])))
  const kept = parseAttachments(doc.yaml['attachments']).map((attachment) => attachment.file)
  const recordings = reader.sounds
    ? recordingsOf(
        parsed.messages.map((message) => message.body),
        kept,
        new Map(attached.filter((file) => file.id && file.local).map((file) => [file.id!, file.local!])),
      )
    : []
  const soundsOf = (files: string[]): ConversationSound[] =>
    files.map((file) => ({ src: soundHref(filed.path, file), href: fileHrefBeside(filed.path, file) }))
  const messages: ConversationMessage[] = parsed.messages.map((message, at) => {
    const { author, voice } = readAuthor(message.heading.replace(/^\S+\s+\S+\s+[-–—]\s+/, ''))
    const [date, time] = message.timestamp.split(' ')
    const href = profileOf(author)
    const played = recordings[at] ?? []
    return {
      id: `m-${filed.day}-${at}`,
      date: date ?? filed.day,
      time: (time ?? '').padStart(5, '0'),
      author,
      mine: owner.is(author),
      ...(href ? { href } : {}),
      // A recording someone sent as a file plays like a voice note, though its heading does not call it one.
      ...(voice || played.length > 0 ? { voice: voice ?? { length: null } } : {}),
      ...(played.length > 0 ? { sounds: soundsOf(played) } : {}),
      html: render(withoutRecordingMarks(message.body, played)),
    }
  })
  const files = new Map<string, ConversationFile>()
  for (const attachment of parseAttachments(doc.yaml['attachments'])) {
    const href = fileHrefBeside(filed.path, attachment.file)
    files.set(href, { name: attachment.file.split('/').pop() ?? attachment.file, href })
  }
  for (const file of attached) if (!files.has(file.href)) files.set(file.href, { name: file.name, href: file.href })
  let lead = leadOf(body, parsed)
  // A capture with no dated headings is one message: what `from:` wrote at the time in `when:`.
  const from = namesIn(doc.yaml['from'])[0]
  if (messages.length === 0 && lead && from && !from.startsWith('#')) {
    const when = /(\d{4}-\d{2}-\d{2})?\D*?(\d{1,2}:\d{2})/.exec(String(doc.yaml['when'] ?? ''))
    const href = profileOf(from)
    // An audio message filed as one clip: the one recording it kept is the message.
    const clips = reader.sounds ? kept.filter(isRecording) : []
    messages.push({
      id: `m-${filed.day}-0`,
      date: when?.[1] ?? filed.day,
      time: (when?.[2] ?? '').padStart(when ? 5 : 0, '0'),
      author: from,
      mine: owner.is(from),
      ...(href ? { href } : {}),
      ...(clips.length === 1 ? { voice: { length: null }, sounds: soundsOf(clips) } : {}),
      html: render(lead),
    })
    lead = ''
  }
  return {
    day: filed.day,
    path: filed.path,
    href: messageHref(filed.path) ?? explorerHref(filed.path),
    summary: text(doc.yaml['summary']) || null,
    lead: lead ? render(lead) : '',
    messages,
    files: [...files.values()],
    yaml: doc.yaml,
  }
}

// --- the page ------------------------------------------------------------------------------

/** The names a `from:`, `to:` or `cc:` value holds: a string, a list, or one string joined by commas. */
function namesIn(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []
  return list
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim().replace(/^dm with\s+/i, ''))
    .filter(Boolean)
}

/** A file's name after its time and its app, as words: the title of last resort. */
function titleFromSlug(relativePath: string): string {
  const parts = messageSlug(relativePath)
    .replace(/^(?:\d{4}-\d{2}-\d{2}_\d{6}|\d{2}-\d{2})_/, '')
    .split('_')
  return (parts.length >= 3 ? parts.slice(2).join(' ') : (parts[parts.length - 1] ?? '')).replace(/-/g, ' ').trim()
}

/** Where a file says it can be opened in its own app: a Slack permalink, a post's address. */
const linkOf = (yaml: Record<string, unknown>): string | undefined =>
  [text(yaml['link']), text(yaml['url'])].find((href) => /^https?:\/\//i.test(href))

const joinNames = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

export async function readConversationView(
  query: { path?: string; day?: string; slug?: string },
  options: { markdownBaseDir: string; markdownDirs: string[] } & ConversationViewOptions,
): Promise<{ ok: true; view: ConversationView } | { ok: false; status: 400 | 403 | 404 | 503; message: string }> {
  const param =
    query.path ??
    (query.day && query.slug ? messagePathOf(query.day, query.slug, options.timeDir, options.markdownBaseDir) : null)
  if (!param) return { ok: false, status: 400, message: 'a path, or a day and a slug, is required' }
  const request = resolveMarkdownPreviewRequest(param, undefined, options.markdownBaseDir, options.markdownDirs)
  if (!request.ok) return request
  const relativePath = request.value.relativePath
  const time = parseTimePath(relativePath)
  if (!isMessagePath(relativePath) || time?.kind !== 'day')
    return { ok: false, status: 404, message: `${relativePath} is not a message under a day` }
  const store = options.store()
  if (!store) return { ok: false, status: 503, message: 'the notebook index is still being built' }

  const read = async (absolute: string): Promise<string | null> => {
    try {
      return (await readMarkdownContent(absolute)).content
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
  }
  const opened = await read(request.value.filePath)
  if (opened === null) return { ok: false, status: 404, message: `no file at ${relativePath}` }

  const base = options.markdownBaseDir
  const index = conversationIndex(store, base)
  // A file saved a moment ago may not be in the index yet; the page still opens on it alone.
  const start: FiledMessage = index.byPath.get(relativePath) ?? {
    path: relativePath,
    absolute: request.value.filePath,
    day: time.date.toString(),
    yaml: Document.fromMarkdown(opened).yaml,
  }
  const linked = linkedFiles(index, start)
  const joined = joinsDays(start.yaml['medium'])
  const shown = joined ? linked : [start]

  const [names, addresses, people] = await Promise.all([
    options.ownerNames?.() ?? [],
    options.ownerAddresses?.() ?? [],
    options.profiles()?.index(),
  ])
  const mine = new Set([...names, ...addresses].map((name) => name.trim().toLowerCase()).filter(Boolean))
  const owner: Owner = { is: (name) => mine.has(name.trim().toLowerCase()) }
  const summaryOf = (rel: string): ProfileSummary | undefined =>
    people?.people.find((p) => p.id === rel) ?? people?.orgs.find((o) => o.id === rel)

  /** A name as the person it resolves to, once per name. */
  const resolved = new Map<string, ConversationPerson & { key: string }>()
  const personOf = (name: string): ConversationPerson & { key: string } => {
    const known = resolved.get(name)
    if (known) return known
    const ref = store.resolve(name)
    let person: ConversationPerson & { key: string } = { key: name.toLowerCase(), name }
    if (ref.type === 'person') {
      const rel = toNotebookRelativePath(base, ref.path)
      const summary = summaryOf(rel)
      person = {
        key: rel,
        name: summary?.name ?? ref.value.name ?? name,
        ...(summary ? { href: profileHref(summary) } : {}),
        ...(ref.value.title ? { title: ref.value.title } : {}),
        ...(ref.value.org ? { org: ref.value.org } : {}),
      }
    }
    resolved.set(name, person)
    return person
  }

  const days: Array<ConversationDay & { yaml: Record<string, unknown> }> = []
  for (const filed of shown) {
    const content = filed.path === relativePath ? opened : await read(filed.absolute)
    if (content !== null)
      days.push(
        readDay(filed, content, {
          owner,
          profileOf: (name) => personOf(name).href,
          sounds: options.sound !== undefined,
        }),
      )
  }

  // Who: the people the files address and the people who wrote, in the order they appear, the owner left out.
  const who = new Map<string, ConversationPerson>()
  let channel: string | null = null
  const meet = (name: string) => {
    if (name.startsWith('#')) channel ??= name
    // A workflow or a bot can post under a dash: a name with no letter or digit in it is nobody.
    else if (/[\p{L}\p{N}]/u.test(name) && !owner.is(name)) {
      const { key, ...person } = personOf(name)
      if (!who.has(key)) who.set(key, person)
    }
  }
  const about = new Map<string, ConversationRef>()
  const tags = new Set<string>()
  for (const day of days) {
    for (const key of ['from', 'to', 'cc']) for (const name of namesIn(day.yaml[key])) meet(name)
    for (const message of day.messages) meet(message.author)
    const rel = day.yaml['rel']
    for (const raw of Array.isArray(rel) ? rel : typeof rel === 'string' ? [rel] : []) {
      if (typeof raw !== 'string' || about.has(raw)) continue
      const ref = store.resolve(raw)
      if (ref.type === 'org' || ref.type === 'person' || ref.type === 'project') {
        const target = toNotebookRelativePath(base, ref.path)
        const summary = ref.type === 'project' ? undefined : summaryOf(target)
        about.set(raw, { label: ref.value.name ?? raw, href: summary ? profileHref(summary) : explorerHref(target) })
      } else if (ref.type === 'unresolved') about.set(raw, { label: raw })
    }
    const line = day.yaml['tags']
    for (const tag of Array.isArray(line) ? line : typeof line === 'string' ? line.split(/[;,]/) : [])
      if (typeof tag === 'string' && tag.trim()) tags.add(tag.trim())
  }

  const first = days[0]
  const medium = text(start.yaml['medium'])
  const everyone = [...who.values()]
  const email = ['email', 'gmail'].includes(medium.toLowerCase())
  // A thread is named for its subject; a direct conversation for the people in it.
  const subject = text(first?.yaml['subject']).replace(/^(?:(?:re|fwd?)\s*:\s*)+/i, '')
  const topic = (email ? subject : '') || first?.summary || subject
  const direct = !channel && !email && everyone.length > 0
  const title =
    (direct ? joinNames(everyone.slice(0, 3).map((person) => person.name)) : topic) || titleFromSlug(relativePath)

  const neighbor = (filed: FiledMessage): ConversationNeighbor => ({
    day: filed.day,
    href: messageHref(filed.path) ?? explorerHref(filed.path),
    title: text(filed.yaml['summary']) || titleFromSlug(filed.path),
  })
  const at = linked.findIndex((filed) => filed.path === relativePath)
  return {
    ok: true,
    view: {
      path: relativePath,
      title,
      direct,
      medium,
      channel,
      link: linkOf(start.yaml) ?? days.map((day) => linkOf(day.yaml)).find(Boolean) ?? null,
      people: everyone,
      about: [...about.values()],
      tags: [...tags],
      days: days.map(({ yaml: _yaml, ...day }) => day),
      earlier: joined
        ? []
        : linked
            .slice(Math.max(0, at - NEIGHBORS_SHOWN), Math.max(0, at))
            .reverse()
            .map(neighbor),
      later: joined ? [] : linked.slice(at + 1, at + 1 + NEIGHBORS_SHOWN).map(neighbor),
    },
  }
}
