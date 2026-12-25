import { versionOf } from '#lib/waitingOn/nudge.ts'
import { type Standing, standingOf } from '#lib/waitingOn/standing.ts'
import { isClosed, lastStep, type Step, type WaitingItem } from '#lib/waitingOn/types.ts'
import { daysBetween } from '#universal/dates/daysBetween.ts'
import { PlainDate, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { weekdayName } from '#universal/dates/whenLabel/mod.ts'
import { type LinkOf, sentence } from '../needsYou/rows.ts'
import type { OffPage } from '../needsYou/types.ts'
import { monthDay, sayDue } from '../needsYou/when.ts'
import { DEALT, type WaitingFact, type WaitingRow } from './types.ts'

const daysFrom = (from: string, to: string) => daysBetween(new PlainDate(from), new PlainDate(to))

/** "today", "yesterday", "Mon", "Jan 7". What was said after midnight is still today while the day is open. */
export function dayWord(ymd: string, today: string): string {
  const days = daysFrom(ymd, today)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  return days < 7 ? weekdayName(ymd).slice(0, 3) : monthDay(ymd)
}

/** Inside a sentence: "yesterday", "today", "tomorrow", "Monday", "Jan 22" */
function dayInWords(ymd: string, today: string): string {
  const days = daysFrom(today, ymd)
  if (Math.abs(days) <= 1) return ['yesterday', 'today', 'tomorrow'][days + 1]!
  return Math.abs(days) < 7 ? weekdayName(ymd) : monthDay(ymd)
}

/** "Friday", "today at 16:00", "tomorrow at noon" */
function dueInWords(due: string, today: string): string {
  const time = due.slice(11).replace(/^0/, '')
  return dayInWords(due.slice(0, 10), today) + (time && ` at ${time === '12:00' ? 'noon' : time}`)
}

const firstName = (who: string) => who.split(/\s+/)[0]!

const DID: Partial<Record<Step['kind'], string>> = {
  asked: 'You asked',
  nudged: 'You asked again',
  back: 'You put it back',
  delivered: 'You have it',
  dropped: 'You let it go',
}

function factOf(step: Step, { who, place }: WaitingItem, today: string): WaitingFact {
  const { kind, by, words = '', source, file } = step
  const notes = source === 'Meeting'
  const mine = DID[words && kind !== 'asked' && kind !== 'nudged' ? 'news' : kind] ?? 'You said'
  const says = notes ? 'From the meeting' : by === null ? mine : `${firstName(who)} said`
  const day = step.at.slice(0, 10)
  const link = source === 'Gmail' && place?.target.medium === 'Email' ? place.target.link : undefined
  return {
    says,
    words,
    ...(notes ? { notes } : {}),
    when: day >= today ? step.at.slice(11).replace(/^0/, '') : dayWord(day, today),
    ...(file ? { file } : link ? { link } : {}),
  }
}

/** At the row's edge, and in full once the row is open. */
function whenOf(item: WaitingItem, { is, rests }: Standing, now: ZonedDateTime): Pick<WaitingRow, 'when' | 'note'> {
  const today = now.plainDateTime.plainDate.ymd
  if (item.hold && item.hold === rests) {
    const day = dayInWords(rests, today)
    return { when: { text: day === 'tomorrow' ? day : `back ${day.slice(0, 3)}` }, note: `Comes back ${day}.` }
  }
  const again = rests ? ` Sky brings it up again ${dayInWords(rests, today)}.` : ''
  if (item.due) {
    const days = daysFrom(item.due.slice(0, 10), today)
    const { text, tone } = sayDue(item.due, now)
    const late = days === 1 ? 'a day late' : `${days} days late`
    const calls = is === 'off' || item.state === 'stuck'
    return {
      // Only what the owner can act on now calls: not what is on track, and not what they just asked about again.
      when: { text: is === 'off' && days > 0 ? late : text, ...(tone && calls && !rests ? { tone } : {}) },
      note: `${is === 'off' ? 'Was due' : 'Due'} ${dueInWords(item.due, today)}.${again}`,
    }
  }
  const next = item.check && is === 'track' ? ` Sky brings it up ${dayInWords(item.check, today)}.` : again
  return {
    when: { text: `since ${dayWord(item.steps[0]!.at.slice(0, 10), today)}` },
    note: `No date was agreed.${next}`,
  }
}

/** What someone needs from the owner before they can go on. */
export const askOf = ({ steps }: WaitingItem): Step => steps.findLast(({ kind }) => kind === 'stuck') ?? steps.at(-1)!

/** Where the owner answers it: in the messenger itself when it has an address, otherwise on the message's own page. */
function answerOf(item: WaitingItem, today: string): WaitingRow['answer'] {
  const ask = askOf(item)
  const { file, link = ask.link } = factOf(ask, item, today)
  return { via: ask.source ?? 'Meeting', ...(link ? { link } : file ? { file } : {}) }
}

/** A thing on the list, as the page shows it. */
export function rowOf(item: WaitingItem, { now, linkOf }: { now: ZonedDateTime; linkOf: LinkOf }): WaitingRow {
  const today = now.plainDateTime.plainDate.ymd
  const standing = standingOf(item, now.plainDateTime)
  const delivered = item.state === 'delivered'
  // Until the day the owner put it off to, it rests like everything else.
  const stuck = item.state === 'stuck' && !(item.hold && item.hold === standing.rests)
  const nudged = !delivered && lastStep(item).kind === 'nudged' && standing.rests !== null
  const says =
    delivered || stuck
      ? item.line
      : nudged
        ? DEALT.nudge
        : // Put back on the list, it is still missing, whatever its last sentence says.
          standing.is === 'track' && lastStep(item).kind !== 'back'
          ? item.line
          : item.late
  return {
    id: item.id,
    version: versionOf(item),
    group: delivered ? 'delivered' : stuck ? 'off' : standing.is,
    who: item.who,
    what: item.what,
    line: sentence(says, { fill: { who: item.who, what: item.what }, linkOf }),
    via: item.steps[0]!.source ?? 'Meeting',
    ...(delivered
      ? { when: { text: dayWord(lastStep(item).at.slice(0, 10), today) }, note: '' }
      : whenOf(item, standing, now)),
    facts: item.steps.map((step) => factOf(step, item, today)),
    ...(item.place && !delivered ? { to: item.place.via } : {}),
    ...(nudged ? { nudged } : {}),
    ...(stuck ? { answer: answerOf(item, today) } : {}),
  }
}

/** Something off the list: what became of it, and when. */
export function closedRow(item: WaitingItem, today: string, linkOf: LinkOf): OffPage {
  const { at, by, words, kind } = lastStep(item)
  const day = dayWord(at.slice(0, 10), today)
  const mine = by === null && !words
  const says = !mine ? item.line : kind === 'dropped' ? DEALT.drop : DEALT.have
  const why = mine ? undefined : item.why?.replace(/[.]$/, '')
  return {
    id: item.id,
    line: sentence(says, { fill: { who: item.who, what: item.what }, linkOf }),
    why: why ? `${why}, ${day}` : day,
  }
}

/** Closed no longer ago than this many days. */
export const isRecent = (item: WaitingItem, today: string, days: number): boolean =>
  isClosed(item) && daysFrom(lastStep(item).at.slice(0, 10), today) <= days
