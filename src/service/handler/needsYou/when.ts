import { DUE } from '#universal/dates/dueOf.ts'
import { Instant, PlainDateTime, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { weekdayName } from '#universal/dates/whenLabel/mod.ts'
import { NIGHT_ENDS } from '../day/mod.ts'
import type { NeedDue, NeedTime } from './types.ts'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Work and Outbox store UTC minutes, Money stores instants, and host approvals use epoch milliseconds. */
export function requestTime(
  label: string,
  value: string | number | undefined,
  now: ZonedDateTime,
): NeedTime | undefined {
  if (value === undefined) return
  try {
    const instant =
      typeof value === 'number'
        ? Instant.fromEpochMilliseconds(value)
        : Instant.from(/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value) ? value.replace(' ', 'T') + 'Z' : value)
    const local = instant.toZonedDateTimeISO(now.timezone).toPlainDateTime()
    return { label, at: local.toString({ smallestUnit: 'minute' }).replace('T', ' ') }
  } catch {
    // An unreadable time must not hide the request.
    return
  }
}

/** Older guests sent the local creation time in the work ID but no time for the question. */
export function workCreated(id: string): NeedTime | undefined {
  const match = /^(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-[0-5]\d_/.exec(id)
  if (!match) return
  const at = match[1] + ' ' + match[2] + ':' + match[3]
  try {
    if (new PlainDateTime(at).normalize().toString() === at) return { label: 'Work created', at }
  } catch {
    return
  }
}

/**
 * The clock deadlines are read against. A day still open after midnight is today until the night ends.
 * In the morning it is the calendar's day, started or not, or what is due by noon would wait for tomorrow.
 */
export const daytime = (now: ZonedDateTime): ZonedDateTime =>
  Number(now.time.split(':')[0]) >= 24 + NIGHT_ENDS ? now.normalize() : now

/** "Jan 22" */
export const monthDay = (ymd: string): string => `${MONTHS[+ymd.slice(5, 7) - 1]} ${+ymd.slice(8, 10)}`

/** How a deadline reads on a row and inside a sentence, seen from now. */
export function sayDue(at: string, now: ZonedDateTime): NeedDue {
  const [, ymd, hour, minute] = DUE.exec(at)!
  const { plainDate: today, time } = now.plainDateTime
  const clock = hour ? `${hour}:${minute}` : ''
  const moment = clock === '12:00' ? 'noon' : clock.replace(/^0/, '')
  // Within a week the weekday says it best. Past that only the date is clear.
  const near = ymd! > today.addDays(-7).ymd && ymd! < today.addDays(7).ymd
  const word = near ? weekdayName(ymd!) : monthDay(ymd!)
  const short = near ? word.slice(0, 3) : word
  if (ymd === today.ymd) {
    const late = clock !== '' && clock < time
    return {
      at,
      word: moment || 'tonight',
      text: late ? `was due ${moment}` : `by ${moment || 'tonight'}`,
      tone: late ? 'late' : 'soon',
    }
  }
  if (ymd! < today.ymd) {
    return { at, word, text: `was due ${ymd === today.addDays(-1).ymd ? 'yesterday' : short}`, tone: 'late' }
  }
  return ymd === today.addDays(1).ymd
    ? { at, word: 'tomorrow', text: 'by tomorrow' }
    : { at, word, text: `by ${short}` }
}
