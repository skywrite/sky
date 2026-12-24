import { PlainDate, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { weekdayName } from '#universal/dates/whenLabel/mod.ts'
import { NIGHT_ENDS } from '../day/mod.ts'
import type { NeedDue } from './types.ts'

const DUE = /^(\d{4}-\d{2}-\d{2})(?: ([01]\d|2[0-3]):([0-5]\d))?$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A real day, with a time of that day or none. Anything else a model wrote is no deadline. */
export function dueOf(value: string | null | undefined): string | null {
  const match = DUE.exec(value?.trim() ?? '')
  if (!match) return null
  try {
    return new PlainDate(match[1]!).ymd === match[1] ? match[0] : null
  } catch {
    return null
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
