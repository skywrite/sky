import type { Line, Talk } from './evidence.ts'

/** A new message, under the short name the model points at it with. */
export interface Fresh {
  ref: string
  talk: Talk
  line: Line
}

/** As much new evidence as one reading takes, oldest first, so a request is always read before its answer. */
export interface Batch {
  talks: { talk: Talk; earlier: Line[]; fresh: Fresh[] }[]
  /** The time of its last message */
  through: string
}

export const BATCH_CHARS = 120_000
const EARLIER_LINES = 4

/** What was already read, by conversation. */
export type ReadKeys = Readonly<Record<string, readonly string[]>>

/** `since` is the first day that counts. A long conversation also brings what was said before it. */
export function batchesOf(talks: Talk[], read: ReadKeys, since: string, limit = BATCH_CHARS): Batch[] {
  const known = new Map(Object.entries(read).map(([id, keys]) => [id, new Set(keys)]))
  const isNew = (talk: Talk, line: Line) => line.at >= since && !known.get(talk.id)?.has(line.key)
  const fresh = talks
    .flatMap((talk) => talk.lines.flatMap((line) => (isNew(talk, line) ? [{ talk, line }] : [])))
    .sort((a, b) => a.line.at.localeCompare(b.line.at))
  const batches: { talk: Talk; line: Line }[][] = []
  let size = 0
  for (const each of fresh) {
    if (!batches.length || size + each.line.words.length > limit) {
      batches.push([])
      size = 0
    }
    batches.at(-1)!.push(each)
    size += each.line.words.length
  }
  return batches.map((lines) => {
    const byTalk = new Map<Talk, Fresh[]>()
    lines.forEach(({ talk, line }, at) => {
      byTalk.set(talk, [...(byTalk.get(talk) ?? []), { ref: `m${at + 1}`, talk, line }])
    })
    return {
      through: lines.at(-1)!.line.at,
      talks: [...byTalk].map(([talk, mine]) => {
        const first = talk.lines.indexOf(mine[0]!.line)
        return { talk, fresh: mine, earlier: talk.lines.slice(Math.max(0, first - EARLIER_LINES), first) }
      }),
    }
  })
}
