import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

/** Whole calendar days from `dayYmd` to `todayYmd` (positive when `dayYmd` is in the past). */
export function daysSince(dayYmd: string, todayYmd: string): number {
  const earlier = new ZonedDateTime({ date: dayYmd, time: '12:00', timezone: 'UTC' })
  const later = new ZonedDateTime({ date: todayYmd, time: '12:00', timezone: 'UTC' })
  return Math.round(earlier.daysBetween(later))
}

/**
 * True when an unfiled meeting from `dayYmd` should be treated as expired ("declared dead").
 *
 * When `expireDays <= 0`, expiry is disabled and nothing expires.
 * When `expireDays = 7`, days up to 7 days old remain active; 8+ days old expire.
 */
export function isMeetingExpired(dayYmd: string, todayYmd: string, expireDays: number): boolean {
  if (!Number.isInteger(expireDays) || expireDays <= 0) return false
  return new PlainDate(dayYmd).addDays(expireDays).ymd < todayYmd
}
