import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import type { ThreadSummary } from '../day/day.tsx'

/**
 * A notebook day and time as the wall-clock moment they name, written so text order is time order.
 * A late hour such as `25:30` becomes the next calendar day's `01:30`. A day with no time sorts before its own times.
 */
export function wallClock(day: string, time?: string | null): string {
  if (!time) return day
  try {
    return new PlainDateTime(`${day} ${time}`).normalize().toString()
  } catch {
    return day
  }
}

/**
 * When a chat last had a message of its own, on any day.
 * The service lists chats in the order it last touched them, which after a restart is the order they started in.
 * Lists that promise the most recently used chat first sort on the messages' own times instead.
 */
export function lastActive(thread: Pick<ThreadSummary, 'day' | 'when' | 'activity' | 'inherited'>): string {
  let latest = ''
  for (const [day, { when }] of Object.entries(thread.activity ?? {})) {
    const at = wallClock(day, when)
    if (at > latest) latest = at
  }
  if (latest) return latest
  // A new branch has only its parent's messages, and their time belongs to the parent.
  return wallClock(thread.day, thread.inherited > 0 ? null : thread.when)
}

/** What a chat list sorts on. */
export interface Recency {
  /** When the chat was last used, as `wallClock` writes it */
  active: string
  /** Its place in the service's list, which settles two chats used within the same minute */
  rank: number
}

function compare(a: Recency, b: Recency): number {
  if (a.active !== b.active) return a.active < b.active ? 1 : -1
  return a.rank - b.rank
}

/**
 * A newest-first comparison for a list that nests branches under their chat.
 * A chat is placed by the most recently used chat in its family, so the one in use is never buried under an older parent.
 */
export function newestFirst<T>(own: (chat: T) => Recency, branches: (chat: T) => readonly T[]): (a: T, b: T) => number {
  const families = new Map<T, Recency>()
  const family = (chat: T): Recency => {
    const known = families.get(chat)
    if (known) return known
    let latest = own(chat)
    // Hand-edited parent keys can form a cycle; count each chat once.
    const seen = new Set<T>([chat])
    const pending = [...branches(chat)]
    while (pending.length > 0) {
      const branch = pending.pop()!
      if (seen.has(branch)) continue
      seen.add(branch)
      if (compare(own(branch), latest) < 0) latest = own(branch)
      pending.push(...branches(branch))
    }
    families.set(chat, latest)
    return latest
  }
  return (a, b) => compare(family(a), family(b))
}
