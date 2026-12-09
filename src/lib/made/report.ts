import * as path from 'node:path'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { MadeAttempt } from './attempts.ts'
import { dayPlaceOf } from './place.ts'
import type { MadeEntry, MadePart } from './types.ts'

/** An earlier time Sky made or changed the same thing. */
export interface MadeTouchView {
  created: string
  dayLabel: string
  time: string
  action: 'created' | 'updated'
  ask: string | null
}

/** One made thing as the page receives it. */
export interface MadeItemView {
  id: string
  kind: string
  title: string
  detail: string | null
  created: string
  day: string
  dayLabel: string
  time: string
  ask: string | null
  brief: string | null
  /**
   * The chat that made it: its thread, and the file it was saved as while that file is still in
   * the notebook. `gone` says a saved chat was known and has since been deleted.
   */
  chat: { thread: string | null; saved: string | null; gone: boolean } | null
  /** The tool calls that made or changed it, so a chat's run can point at it */
  calls: string[]
  url: string | null
  /**
   * The thing itself: the first of its files still on disk, else where the first one was.
   * `folder` is the page of the day's files it is kept in, when it is kept with a day.
   */
  file: { name: string; place: string; present: boolean; folder: string | null } | null
  /** The positions of its files the page can show in place */
  shown: number[]
  note: string | null
  from: Array<{ label: string; href: string | null }>
  about: string[]
  history: MadeTouchView[]
  /** How long it plays, in seconds; null for a thing that does not play */
  seconds: number | null
  /** The parts of something that plays, each with the second it starts at */
  parts: MadePart[]
}

export interface MadeAttemptView {
  id: string
  kind: string
  title: string
  line: string
  thread: string
  ask: string | null
}

export interface MadeReportView {
  items: MadeItemView[]
  making: MadeAttemptView[]
  stopped: MadeAttemptView[]
}

/** What the page cannot be told by a record alone: what is on disk, and where a chat was filed. */
export interface MadeFacts {
  /** The notebook's current day, `YYYY-MM-DD` */
  today: string
  home: string
  /** Where the days' files are kept */
  attachmentsRoot?: string
  present: (file: string) => boolean
  /** Whether the page can show this kind of file in place */
  showable: (file: string) => boolean
  /** The saved chat a thread was filed as, relative to the notebook root */
  savedChat: (thread: string) => string | null
  /** Whether a saved chat is still in the notebook: one deleted since is not linked to */
  chatFiled: (saved: string) => boolean
  /** The saved chat that worked on a file outside this Mac, by the file's address */
  chatOfUrl: (url: string) => string | null
  /** The projects and people a saved chat is about */
  aboutChat: (saved: string) => string[]
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Today", "Yesterday", else the weekday and date; the year only when it is not this one. */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today'
  const now = new PlainDate(today)
  if (day === now.addDays(-1).ymd) return 'Yesterday'
  const date = new PlainDate(day)
  const [year, month, dayOfMonth] = date.ymdParts
  const label = `${date.dayLong} ${Number(dayOfMonth)} ${MONTHS[Number(month) - 1]}`
  return year === now.yearPadded ? label : `${label} ${year}`
}

/**
 * The folder a file is in, as a person would say it. A file kept with a day names the day when
 * today is known: "today's files", "the files of Thursday 3 Dec".
 */
export function placeOf(file: string, places: { home: string; attachmentsRoot?: string; today?: string }): string {
  const dir = path.dirname(file)
  if (dir === path.join(places.home, 'Desktop')) return 'the Desktop'
  if (dir === path.join(places.home, 'Downloads')) return 'Downloads'
  const kept = places.attachmentsRoot ? dayPlaceOf(file, places.attachmentsRoot) : null
  if (kept) {
    if (!places.today) return "the day's files"
    const label = dayLabel(kept.day, places.today)
    return label === 'Today' || label === 'Yesterday' ? `${label.toLowerCase()}'s files` : `the files of ${label}`
  }
  return dir.startsWith(places.home + path.sep) ? `~${dir.slice(places.home.length)}` : dir
}

/** The page of the day's files a file is kept in, folder and all; null for a file kept anywhere else. */
export function dayFilesHref(file: string, attachmentsRoot?: string): string | null {
  const kept = attachmentsRoot ? dayPlaceOf(file, attachmentsRoot) : null
  if (!kept) return null
  const folder = kept.folder.split('/').filter(Boolean).map(encodeURIComponent).join('/')
  return `/${kept.day}/files${folder ? `/${folder}` : ''}`
}

/** How long something plays, as a person says it at a glance: "45 s", "9 min". */
export function playLength(seconds: number): string {
  return seconds < 59.5 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`
}

const dayOf = (created: string) => created.slice(0, 10)
const timeOf = (created: string) => created.slice(11, 16)

export function viewOf(entry: MadeEntry, facts: MadeFacts): MadeItemView {
  const paths = entry.paths ?? []
  // The first file still on disk is the thing; when none is, the first says where it was.
  const file = paths.find((candidate) => facts.present(candidate)) ?? paths[0]
  const filed = entry.thread ? facts.savedChat(entry.thread) : entry.url ? facts.chatOfUrl(entry.url) : null
  // A saved chat deleted since is not offered: the link would lead nowhere.
  const saved = filed && facts.chatFiled(filed) ? filed : null
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    detail: entry.detail ?? (entry.seconds ? playLength(entry.seconds) : null),
    created: entry.created,
    day: dayOf(entry.created),
    dayLabel: dayLabel(dayOf(entry.created), facts.today),
    time: timeOf(entry.created),
    ask: entry.ask ?? null,
    brief: entry.brief ?? null,
    chat: entry.thread || filed ? { thread: entry.thread ?? null, saved, gone: Boolean(filed) && !saved } : null,
    calls: [entry, ...(entry.history ?? [])].flatMap((made) => made.call ?? []),
    url: entry.url ?? null,
    file: file
      ? {
          name: path.basename(file),
          place: placeOf(file, facts),
          present: facts.present(file),
          folder: dayFilesHref(file, facts.attachmentsRoot),
        }
      : null,
    shown: paths.flatMap((candidate, index) => (facts.present(candidate) && facts.showable(candidate) ? [index] : [])),
    note: entry.note ?? null,
    from: (entry.from ?? []).map((source) => ({ label: source.label, href: source.url ?? null })),
    about: saved ? facts.aboutChat(saved) : [],
    history: (entry.history ?? []).map((touch) => ({
      created: touch.created,
      dayLabel: dayLabel(dayOf(touch.created), facts.today),
      time: timeOf(touch.created),
      action: touch.action,
      ask: touch.ask ?? touch.brief ?? null,
    })),
    seconds: entry.seconds ?? null,
    parts: entry.parts ?? [],
  }
}

export function attemptView(attempt: MadeAttempt): MadeAttemptView {
  return {
    id: attempt.id,
    kind: attempt.kind,
    title: attempt.title,
    line: attempt.state === 'making' ? 'Being made now' : `Stopped. ${attempt.reason ?? 'The chat has the reason.'}`,
    thread: attempt.thread,
    ask: attempt.ask ?? null,
  }
}

/**
 * The names a saved chat's `rel` gives it: its projects and people. Links to files and to other
 * notes are what the chat touched, not what it is about.
 */
export function aboutOf(rel: Iterable<string>): string[] {
  const names: string[] = []
  for (const entry of rel) {
    const value = entry.trim()
    if (!value || value.includes('](') || /^https?:/i.test(value) || value.endsWith('.md')) continue
    const name = value.startsWith('projects/') ? value.slice('projects/'.length) : value
    if (name.includes('/') || names.includes(name)) continue
    names.push(name)
  }
  return names.slice(0, 6)
}
