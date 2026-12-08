import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const parts = (ymd: string): [number, number] => [Number(ymd.slice(5, 7)), Number(ymd.slice(8, 10))]

/** `Mar 9` for a day. */
export function monthDay(ymd: string): string {
  const [month, day] = parts(ymd)
  return `${MONTHS[month - 1]} ${day}`
}

/** `Monday, March 9`: a day as a section's heading. */
export function longDay(ymd: string): string {
  const [month, day] = parts(ymd)
  return `${new PlainDate(ymd).dayLong}, ${MONTHS_LONG[month - 1]} ${day}`
}

/** `Monday Mar 9`: a day inside a sentence. */
export function weekdayMonthDay(ymd: string): string {
  return `${new PlainDate(ymd).dayLong} ${monthDay(ymd)}`
}

/** The days a conversation ran, in a sentence: one day, or the first to the last. */
export function daySpan(first: string, last: string): string {
  return first === last ? weekdayMonthDay(first) : `${weekdayMonthDay(first)} to ${weekdayMonthDay(last)}`
}
