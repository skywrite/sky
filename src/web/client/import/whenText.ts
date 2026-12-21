import { PlainDate } from '#universal/dates/nbdt/mod.ts'

const WHEN = /^(\d{4}-\d{2}-\d{2}) (\d{1,2}):([0-5]\d)$/

function read(when: string): { ymd: string; hour: number; minute: string } | null {
  const parts = WHEN.exec(when.trim())
  if (!parts) return null
  try {
    return { ymd: new PlainDate(parts[1]).ymd, hour: Number(parts[2]), minute: parts[3] }
  } catch {
    // Shaped like a date, on a day its month does not have.
    return null
  }
}

/** Whether an import can start then: a real day and a clock time, 25:30 included. */
export function isWhen(when: string): boolean {
  return read(when) !== null
}

/** `2026-09-01 08:43` as `Today, 8:43 AM`, `Yesterday, 8:43 AM` or `2026-09-01 · 8:43 AM`; anything else as written. */
export function whenText(when: string, todayYmd: string | null): string {
  const parts = read(when)
  if (!parts) return when
  const { ymd, hour, minute } = parts
  // Past midnight on an unfinished day keeps the notebook's own clock: 25:30 has no AM or PM.
  const time = hour < 24 ? `${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}` : `${hour}:${minute}`
  if (ymd === todayYmd) return `Today, ${time}`
  if (todayYmd && ymd === new PlainDate(todayYmd).addDays(-1).ymd) return `Yesterday, ${time}`
  return `${ymd} · ${time}`
}
