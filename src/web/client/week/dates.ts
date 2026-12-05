/** Words for the dates a week is made of. */

const MONTHS = [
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

function parts(ymd: string): { year: number; month: number; day: number } {
  const [year, month, day] = ymd.split('-').map(Number)
  return { year, month, day }
}

/** `September 7` */
export function monthDay(ymd: string): string {
  const { month, day } = parts(ymd)
  return `${MONTHS[month - 1]} ${day}`
}

/** `Sep 7` */
export function shortDate(ymd: string): string {
  const { month, day } = parts(ymd)
  return `${MONTHS[month - 1].slice(0, 3)} ${day}`
}

/** `August 31 – September 6`, or `September 7 – 13` inside one month */
export function rangeLabel(start: string, end: string): string {
  const a = parts(start)
  const b = parts(end)
  return a.month === b.month ? `${MONTHS[a.month - 1]} ${a.day} – ${b.day}` : `${monthDay(start)} – ${monthDay(end)}`
}
