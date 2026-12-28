import { kindFacts, type MadeFilter } from './kinds.ts'

/** Where a made thing came from: the chat that made it, live or saved. */
export interface MadeChat {
  /** The thread that made it; it may have ended since */
  thread: string | null
  /** The saved chat, relative to the notebook root, while that file is still in the notebook */
  saved: string | null
  /** The chat was saved and has been deleted since: there is nothing left to open */
  gone: boolean
}

/** A source a thing was made from; a link when Sky knows where it is. */
export interface MadeSource {
  label: string
  href: string | null
}

/** A named stretch of something that plays, and the second it starts at. */
export interface MadePart {
  title: string
  start: number
}

/** A file kept on this Mac. */
export interface MadeFile {
  name: string
  /** The folder it is in, as a person would say it: "the Desktop" */
  place: string
  /** False once it has been moved or deleted */
  present: boolean
  /** The page of the day's files it is kept in, folder and all; null when it is kept anywhere else */
  folder: string | null
}

/** An earlier time Sky made or changed the same thing. */
export interface MadeTouch {
  created: string
  dayLabel: string
  time: string
  action: 'created' | 'updated'
  ask: string | null
}

/** One made thing, as `GET /made/_api/list` sends it. */
export interface MadeItem {
  id: string
  kind: string
  title: string
  /** "2 pages", "3 images" */
  detail: string | null
  /** `YYYY-MM-DD HH:MM:SS`, notebook time: it orders the list and marks what is new */
  created: string
  /** The day it was made, `YYYY-MM-DD` */
  day: string
  /** "Today", "Yesterday", "Thursday 3 Dec" */
  dayLabel: string
  /** The time of day it was made, as the person reads clocks */
  time: string
  /** The person's own words, when a chat made it */
  ask: string | null
  /** What Sky was told to make, when the person's words are not known */
  brief: string | null
  chat: MadeChat | null
  /** The tool calls that made or changed it: a chat's run points here by its call */
  calls: string[]
  /** Where it lives outside this Mac */
  url: string | null
  file: MadeFile | null
  /** The positions of its files the page can show in place: an image run can save several */
  shown: number[]
  /** The day note that records it, relative to the notebook root */
  note: string | null
  from: MadeSource[]
  /** The projects and people it is for */
  about: string[]
  /** Earlier touches of the same thing, newest first; empty for a thing made once */
  history: MadeTouch[]
  /** How long it plays, in seconds; null for a thing that does not play */
  seconds: number | null
  /** The parts of a podcast, in order; empty when it was recorded as one piece */
  parts: MadePart[]
}

/** A thing being made, or one that stopped before it was finished. */
export interface MadeAttempt {
  id: string
  kind: string
  title: string
  /** What Sky is doing, or why it stopped */
  line: string
  thread: string
  ask: string | null
}

export interface MadeReport {
  items: MadeItem[]
  making: MadeAttempt[]
  stopped: MadeAttempt[]
}

export interface MadeGroup {
  day: string
  label: string
  items: MadeItem[]
}

/** The filters worth showing: All, then each kind the list holds, in a fixed order. One kind needs no filter. */
export function filtersOf(items: MadeItem[]): MadeFilter[] {
  const order: Exclude<MadeFilter, 'all'>[] = ['documents', 'spreadsheets', 'slides', 'pdfs', 'podcasts', 'images']
  const present = new Set(items.map((item) => kindFacts(item.kind).filter))
  const shown = order.filter((filter) => present.has(filter))
  return shown.length > 1 ? ['all', ...shown] : []
}

export function filterItems(items: MadeItem[], filter: MadeFilter): MadeItem[] {
  return filter === 'all' ? items : items.filter((item) => kindFacts(item.kind).filter === filter)
}

/** The list by day, in the order it arrived: newest first. */
export function groupByDay(items: MadeItem[]): MadeGroup[] {
  const groups: MadeGroup[] = []
  for (const item of items) {
    const last = groups.at(-1)
    if (last?.day === item.day) last.items.push(item)
    else groups.push({ day: item.day, label: item.dayLabel, items: [item] })
  }
  return groups
}

/**
 * The line under a title: the person's words in quotes, else what Sky was told, as it was written.
 * An image made before Sky kept the person's words is titled by its own prompt, and saying the
 * prompt twice tells nothing more, so that line is left out.
 */
export function askLine(item: Pick<MadeItem, 'ask' | 'brief' | 'title'>): string | null {
  if (item.ask) return `“${item.ask}”`
  if (!item.brief) return null
  const title = item.title.replace(/…$/, '').trim()
  return title && item.brief.replace(/\s+/g, ' ').trim().startsWith(title) ? null : item.brief
}

/**
 * What taking a thing off the list does to it. A file on this Mac goes to the Trash, so the control
 * says Delete. A thing that lives in Google or Notion, one that is kept in Reference Files, or one
 * whose file is already gone only leaves the list.
 */
export function removeLabel(item: Pick<MadeItem, 'url' | 'file'>, kept = false): 'Delete' | 'Remove from Sky Made' {
  return !item.url && item.file?.present && !kept ? 'Delete' : 'Remove from Sky Made'
}

/** The sentence shown once a thing is off the list: what moved, and what did not. */
export function removedLine(
  item: Pick<MadeItem, 'title' | 'url'>,
  trashed: number,
  home?: string,
  kept = false,
): string {
  const title = item.title.length > 48 ? `${item.title.slice(0, 47).trimEnd()}…` : item.title
  if (trashed > 0) return `Moved “${title}” to the Trash`
  if (kept) return `Removed “${title}” from Sky Made. It is still in Reference Files.`
  if (item.url && (!item.url.startsWith('/') || home))
    return `Removed “${title}” from Sky Made. It is still in ${home ?? 'its own app'}.`
  return `Removed “${title}” from Sky Made`
}

/** Where a thing opens: its place outside this Mac, else the first of its files the service can show. */
export function openHref(item: Pick<MadeItem, 'id' | 'url' | 'shown'>): string | null {
  if (item.url) return item.url
  return item.shown.length > 0 ? fileHref(item.id, item.shown[0]) : null
}

export function fileHref(id: string, index = 0): string {
  const path = `/made/_api/file/${encodeURIComponent(id)}`
  return index > 0 ? `${path}?n=${index}` : path
}

/** The file one tool call made: a chat knows its call before the thing has a name. */
export function callFileHref(call: string): string {
  return `/made/_api/call/${encodeURIComponent(call)}`
}

/** A picture of a made PDF's first page. */
export function previewHref(id: string): string {
  return `/made/_api/preview/${encodeURIComponent(id)}`
}

/** A made thing's own address. */
export function madeHref(id?: string): string {
  return id ? `/made?item=${encodeURIComponent(id)}` : '/made'
}

/** Sky Made, opened on what one tool call made: a chat knows its call before the thing has a name. */
export function madeCallHref(call: string): string {
  return `/made?call=${encodeURIComponent(call)}`
}

/** The thing the page's address names, by its own id or by the tool call that made it. */
export function askedItem(items: MadeItem[], search: string): MadeItem | undefined {
  const params = new URLSearchParams(search)
  const id = params.get('item')
  const call = params.get('call')
  if (id) return items.find((item) => item.id === id)
  return call ? items.find((item) => item.calls.includes(call)) : undefined
}
