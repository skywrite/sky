import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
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

function parseYmd(ymd: string): PlainDate | null {
  try {
    return new PlainDate(ymd)
  } catch {
    return null
  }
}

/** `Monday, June 17`, adding the year when it differs from today's year. */
export function reviewHeadingDate(ymd: string, todayYmd?: string): { full: string; relative: string | null } {
  const date = parseYmd(ymd)
  if (!date) return { full: ymd, relative: null }
  const today = todayYmd ? parseYmd(todayYmd) : null
  const includeYear = Boolean(today && date.year !== today.year)
  const full = `${date.dayLong}, ${MONTHS_LONG[date.month - 1]} ${date.day}${includeYear ? `, ${date.year}` : ''}`
  const relative = today && date.addDays(1).ymd === today.ymd ? 'Yesterday' : null
  return { full, relative }
}

/** `Jun 17` for inline metadata stamps; returns the input unchanged if not a YYYY-MM-DD date. */
export function reviewShortDate(ymd: string): string {
  const date = parseYmd(ymd)
  if (!date) return ymd
  return `${MONTHS_SHORT[date.month - 1]} ${date.day}`
}

/** `Tue, Jun 18` for carry explanations; returns the input unchanged if not a YYYY-MM-DD date. */
export function reviewWeekdayDate(ymd: string): string {
  const date = parseYmd(ymd)
  if (!date) return ymd
  return `${date.dayShort}, ${MONTHS_SHORT[date.month - 1]} ${date.day}`
}
