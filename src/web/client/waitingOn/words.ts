import type { WaitingGroup, WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { countWord } from '../needsYou/words.ts'

export const GROUP_TITLE: Record<WaitingGroup, string> = {
  off: 'Off Track',
  quiet: 'Gone Quiet',
  delivered: 'Delivered',
  track: 'On Track',
}

export const firstName = (who: string): string => who.split(/\s+/)[0]!

export interface Counts {
  off: number
  quiet: number
  /** How many of those two the owner has asked about again */
  nudged: number
  /** Everything still owed */
  out: number
}

export function countsOf(rows: WaitingRow[]): Counts {
  const count = (test: (row: WaitingRow) => boolean) => rows.filter(test).length
  return {
    off: count(({ group }) => group === 'off'),
    quiet: count(({ group }) => group === 'quiet'),
    nudged: count(({ nudged }) => nudged === true),
    out: count(({ group }) => group !== 'delivered'),
  }
}

const inside = (count: number) => countWord(count).toLowerCase()

/** "Two of seven are", "Both are", "All seven are" */
function share(count: number, out: number, one: string, more: string): string {
  if (count === out)
    return out === 1 ? `One thing is out, and it ${one}` : `${out === 2 ? 'Both' : `All ${inside(out)}`} ${more}`
  return `${countWord(count)} of ${inside(out)} ${count === 1 ? one : more}`
}

/** The page's answer to its own question, in a sentence or two. */
export function glance({ off, quiet, nudged, out }: Counts, state: 'ok' | 'first' | 'failed' | 'unconnected'): string {
  if (state === 'unconnected') return 'Sky can’t see what others owe you yet.'
  if (state === 'first') return 'Sky is reading your last two weeks.'
  if (state === 'failed') return 'Sky couldn’t finish checking.'
  if (out === 0) return 'You aren’t waiting on anyone.'
  if (off + quiet === 0) return `${share(out, out, 'is on track', 'are on track')}.`
  const gone = `${quiet === 1 ? 'has' : 'have'} gone quiet`
  const slipped =
    off === 0
      ? share(quiet, out, 'has gone quiet', 'have gone quiet')
      : `${share(off, out, 'is off track', 'are off track')}${quiet ? `, and ${inside(quiet)} ${gone}` : ''}`
  if (!nudged) return `${slipped}.`
  const all = nudged === off + quiet && nudged > 1
  return `${slipped}. You nudged ${!all ? inside(nudged) : nudged === 2 ? 'both' : 'all of them'}.`
}
