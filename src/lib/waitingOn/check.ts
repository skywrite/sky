import { hash } from '#lib/outbox/files.ts'
import { Instant, type PlainDate, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { type Batch, batchesOf } from './batches.ts'
import { applyReading } from './changes.ts'
import type { Evidence, Owed } from './evidence.ts'
import { withPlaces } from './places.ts'
import type { ReadBatch } from './read.ts'
import type { WaitingFile, WaitingStore } from './store.ts'
import { isClosed, stampOf, type WaitingItem } from './types.ts'

/** How far back the first check looks, and how old a message can be and still be read. */
export const LOOK_BACK_DAYS = 14

export interface CheckOptions {
  store: WaitingStore
  gather: (since: { today: PlainDate; days: number; mail: WaitingFile['mail']; owed: Owed }) => Promise<Evidence>
  read: ReadBatch
  owner: string
  isOwner: (name: string) => boolean
  /** What the owner's automation says belongs on the list */
  rules: string
  now: () => ZonedDateTime
  /** How many batches one check reads. The next one goes on from there. */
  batches?: number
}

export interface CheckResult {
  /** `more`: there is more to read next time. `busy`: another check is under way, and this one left it to that. */
  outcome: 'done' | 'more' | 'nothing' | 'busy'
  added: number
  closed: number
}

const instantOf = (now: ZonedDateTime) => Instant.fromEpochMilliseconds(now.epochMilliseconds).toString()

/** Remembers the messages of a batch as read, and forgets those too old to come up again. */
function remember(read: WaitingFile['read'], { talks }: Batch, today: PlainDate): WaitingFile['read'] {
  const oldest = today.addDays(-LOOK_BACK_DAYS * 2).ymd
  const next = Object.fromEntries(Object.entries(read).filter(([, { day }]) => day >= oldest))
  for (const { talk, fresh } of talks) {
    const known = next[talk.id]?.keys ?? []
    next[talk.id] = { day: today.ymd, keys: [...known, ...fresh.map(({ line }) => line.key)] }
  }
  return next
}

/** Where an answer to anything still open can turn up. */
function owedIn(items: WaitingItem[]): Owed {
  const open = items.filter((item) => !isClosed(item))
  return {
    talks: new Set(open.flatMap(({ steps }) => steps.flatMap(({ talk }) => talk ?? []))),
    people: [
      ...new Set(open.flatMap(({ who, place }) => (place?.target.medium === 'Email' ? [who, place.target.to] : [who]))),
    ],
  }
}

/**
 * Reads what is new since the last check, in the order it was written, and puts what it finds on the list.
 * Each batch is saved as it is done, so a check that is cut off goes on from there.
 */
export async function checkWaiting(options: CheckOptions, signal?: AbortSignal): Promise<CheckResult> {
  const { store, rules } = options
  // Messages carry the time on the wall, so the check reads by it too, even while yesterday's day is still open.
  const now = options.now().normalize()
  const today = now.plainDateTime.plainDate
  const since = today.addDays(-LOOK_BACK_DAYS).ymd
  const followed = hash(rules)
  const token = await store.start(instantOf(now), since)
  if (!token) return { outcome: 'busy', added: 0, closed: 0 }

  const mine = (list: WaitingFile) => list.running?.token === token
  const counts = { added: 0, closed: 0 }
  let problem: string | null = null
  try {
    const before = await store.read()
    const evidence = await options.gather({
      today,
      days: LOOK_BACK_DAYS,
      mail: before.mail,
      owed: owedIn(before.items),
    })
    const read = Object.fromEntries(Object.entries(before.read).map(([id, { keys }]) => [id, keys]))
    const batches = batchesOf(evidence.talks, read, since)
    // New rules can move what is already on the list, so they are worth a reading of their own.
    const open = before.items.some((item) => !isClosed(item))
    if (!batches.length && open && before.rules !== followed) batches.push({ talks: [], through: stampOf(now) })
    const taken = batches.slice(0, options.batches)

    for (const [at, batch] of taken.entries()) {
      signal?.throwIfAborted()
      const { items: seen } = await store.read()
      const reading = await options.read(
        { owner: options.owner, rules, now: stampOf(now), items: seen, batch, more: at < batches.length - 1 },
        signal,
      )
      await store.change((list) => {
        if (!mine(list)) return list
        const items = withPlaces(
          applyReading({ seen, items: list.items }, reading, batch, options.isOwner),
          evidence.talks,
        )
        const wasClosed = new Set(list.items.filter(isClosed).map(({ id }) => id))
        counts.added += items.length - list.items.length
        counts.closed += items.filter((item) => isClosed(item) && !wasClosed.has(item.id)).length
        const running = { ...list.running!, through: batch.through }
        return { ...list, items, read: remember(list.read, batch, today), running }
      })
    }
    if (taken.length < batches.length) return { outcome: 'more', ...counts }
    await store.change((list) =>
      mine(list)
        ? {
            ...list,
            // A mail account out of reach keeps its marks, so its threads are not all read again.
            mail: { ...(evidence.failed.length ? list.mail : {}), ...evidence.mail },
            rules: followed,
            checked: instantOf(now),
            failed: evidence.failed,
          }
        : list,
    )
    return { outcome: batches.length ? 'done' : 'nothing', ...counts }
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    await store.change((list) => (mine(list) ? { ...list, problem, running: null } : list))
  }
}
