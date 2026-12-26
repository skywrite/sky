import { Instant, instantNow, PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Need, NeedKind, NeedsYouReport } from '../../../service/handler/needsYou/types.ts'

export const KIND_TITLE: Record<NeedKind, string> = {
  response: 'Needs Response',
  decision: 'Decisions',
  review: 'Review & Approval',
  direction: 'Needs Direction',
  followthrough: 'Follow-through',
}

const NUMBERS = 'No One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve'.split(' ')

/** A count at the start of a sentence: in words up to twelve, then in digits. */
export const countWord = (count: number): string => NUMBERS[count] ?? String(count)

/**
 * The first deadline among what can wait, such as "Thursday". Only one in the coming week says anything
 * about today, and something already late leaves none to promise.
 */
export function restUntil(rest: Need[], today: string): string | null {
  const [first] = rest.flatMap(({ due }) => due ?? []).sort((a, b) => a.at.localeCompare(b.at))
  const soon = first && first.at.slice(0, 10) <= new PlainDate(today).addDays(7).ymd
  return soon && first.tone !== 'late' ? first.word : null
}

/** What can't wait, by when the last of it is needed. */
export function urgentTitle(urgent: Need[], today: string): string {
  const dues = urgent.map((need) => need.due?.at ?? '')
  if (dues.every((at) => at.startsWith(`${today} `) && at.slice(11) <= '12:00')) return 'Before Noon'
  return dues.every((at) => at.startsWith(today)) ? 'Today' : 'Can’t Wait'
}

const HOLDS_MS = 15 * 60_000

/** A look that follows a recent one changes little. After a longer break the page can't speak before it is over. */
export function outdated({ looking, checked }: Pick<NeedsYouReport, 'looking' | 'checked'>, now = instantNow()) {
  const since = (at: string) => Instant.from(now).epochMilliseconds - Instant.from(at).epochMilliseconds
  return looking && (!checked || since(checked) > HOLDS_MS)
}

export interface Counts {
  urgent: number
  agents?: number
  rest: number
  until: string | null
}

/** The page's answer to its own question, in one sentence. */
export function glance(
  { urgent, agents = 0, rest, until }: Counts,
  state: 'ok' | 'reading' | 'failed' | 'unconnected' | 'unbegun',
): string {
  if (agents) {
    const requests = agents === 1 ? 'One request from an agent' : `${countWord(agents)} requests from agents`
    if (!urgent) return requests + '.'
    return `${requests} and ${countWord(urgent).toLowerCase()} urgent ${urgent === 1 ? 'item' : 'items'}.`
  }
  if (urgent > 0) return `${countWord(urgent)} ${urgent === 1 ? 'thing' : 'things'} can’t wait.`
  // Sky says the day is clear, or that all of it can wait, only once it has seen all of it.
  if (state === 'unconnected') return 'Sky can’t see who is waiting on you yet.'
  if (state === 'failed') return 'Sky couldn’t finish checking.'
  const things = `${countWord(rest)} ${rest === 1 ? 'thing needs' : 'things need'} you`
  if (state === 'reading') return rest === 0 ? 'Sky is reading what came in.' : `${things} so far.`
  if (rest === 0)
    return state === 'unbegun' ? 'Start your first day, and Sky will look for what needs you.' : 'Nothing needs you.'
  if (rest === 1) return `${things}. It can wait.`
  if (until && rest > 2) return `${things}, none before ${until}.`
  return `${things}. ${rest === 2 ? 'Both' : 'All'} can wait.`
}

/** Rows in the report's order, with what was settled on this visit still standing where it was. */
export function keepPlaces<Row extends { id: string }>(
  previous: Row[],
  items: Row[],
  settled: (id: string) => boolean,
): Row[] {
  const next = [...items]
  previous.forEach((need, at) => {
    if (!settled(need.id) || next.some(({ id }) => id === need.id)) return
    const above = previous.slice(0, at).findLast(({ id }) => next.some((row) => row.id === id))
    next.splice(above ? next.findIndex(({ id }) => id === above.id) + 1 : 0, 0, need)
  })
  return next
}
