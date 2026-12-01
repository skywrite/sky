import { calendarDayStart, Instant, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

export const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS

/** Reminders dropping within this window rise to the top "Expiring soon" tier. */
export const EXPIRING_SOON_HOURS = 24
export const EXPIRING_SOON_MS = EXPIRING_SOON_HOURS * HOUR_MS

/** Minimum hours after active day start before reminders become eligible to expunge. */
export const DAY_GRACE_HOURS = 6
export const DAY_GRACE_MS = DAY_GRACE_HOURS * HOUR_MS

/** Expunge skips when the owner has been idle at least this long. */
export const ACTIVE_IDLE_THRESHOLD_MS = 30 * 60_000

/** Overnight quiet hours (local civil clock): never expunge between 22:00 and 07:00. */
export const QUIET_START_HOUR = 22
export const QUIET_END_HOUR = 7

export type ReminderExpiryUrgency = 'soon' | 'warning' | 'critical'

export interface ReminderExpiryComputationInput {
  /** Epoch ms when the reminder was created or last kept/rescheduled. */
  createdAtMs: number
  /** Configured expireDays (> 0). */
  expireDays: number
  /** Current instant in epoch ms. */
  nowMs: number
  /** IANA timezone for local quiet-hour boundaries. */
  timezone: string
  /** Epoch ms when the active notebook day started, if known. */
  dayStartedMs?: number | null
  /** Epoch ms of first observed activity on the active notebook day, if known. */
  dayFirstActiveMs?: number | null
}

export interface ReminderExpiry {
  /** Earliest instant (ISO UTC string) at which this reminder can be expunged. */
  expiresAt: string
  /** Epoch ms corresponding to expiresAt. */
  expiresAtMs: number
  /** Milliseconds remaining from nowMs until expiresAtMs (may be <= 0 when overdue for sweep). */
  remainingMs: number
  /** True when within the 24-hour priority window (or already eligible for the next active sweep). */
  soon: boolean
}

/** Whether a local civil hour (0-23) falls inside overnight quiet hours [22:00, 07:00). */
export function isReminderQuietHour(hour: number): boolean {
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR
}

/**
 * Push an instant forward out of overnight quiet hours [22:00, 07:00) to 07:00 local time.
 * Keeps the countdown honest with the expunge automation's overnight guard.
 */
export function snapOutOfQuietHours(epochMs: number, timezone: string): number {
  const local = Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timezone)
  const hour = local.hour
  if (!isReminderQuietHour(hour)) return epochMs
  const targetDate =
    hour >= QUIET_START_HOUR
      ? new PlainDate(local.toPlainDate().toString()).addDays(1).ymd
      : local.toPlainDate().toString()
  return new ZonedDateTime({
    date: targetDate,
    time: `${String(QUIET_END_HOUR).padStart(2, '0')}:00`,
    timezone,
  }).epochMilliseconds
}

/** Parse a day's `started: HH:MM` (including extended hours) into epoch ms. */
export function dayStartedEpochMs(dayYmd: string, started: string | null | undefined, timezone: string): number | null {
  if (!started || !/^\d{1,3}:[0-5]\d$/.test(started.trim())) return null
  try {
    return new ZonedDateTime({ date: dayYmd, time: started.trim(), timezone }).epochMilliseconds
  } catch {
    return null
  }
}

/** Compute today's 6-hour active-day grace floor: max(dayStarted, firstActive) + 6h. */
export function activeDayGraceFloorMs(
  dayStartedMs: number | null | undefined,
  dayFirstActiveMs: number | null | undefined,
): number | null {
  if (dayStartedMs == null && dayFirstActiveMs == null) return null
  const anchor =
    dayStartedMs != null && dayFirstActiveMs != null
      ? Math.max(dayStartedMs, dayFirstActiveMs)
      : (dayStartedMs ?? dayFirstActiveMs!)
  return anchor + DAY_GRACE_MS
}

/** Fallback creation timestamp for legacy v1 date-only entries: local midnight of firstSeen. */
export function legacyFirstSeenEpochMs(firstSeenYmd: string, timezone: string): number {
  return calendarDayStart(firstSeenYmd, timezone)
}

/**
 * Compute when an ad-hoc reminder becomes eligible to expunge and whether it belongs
 * in the top 24-hour "Expiring soon" priority tier.
 *
 * The 3-day window is approximate: expiry is held until both the rolling window AND
 * today's 6-hour active-day grace floor have elapsed, and never fires during overnight
 * quiet hours.
 */
export function computeReminderExpiry(input: ReminderExpiryComputationInput): ReminderExpiry {
  const { createdAtMs, expireDays, nowMs, timezone, dayStartedMs, dayFirstActiveMs } = input
  const rawExpiryMs = createdAtMs + expireDays * DAY_MS
  const graceFloor = activeDayGraceFloorMs(dayStartedMs, dayFirstActiveMs)
  let expiresAtMs = graceFloor !== null ? Math.max(rawExpiryMs, graceFloor) : rawExpiryMs
  expiresAtMs = snapOutOfQuietHours(expiresAtMs, timezone)
  const remainingMs = expiresAtMs - nowMs
  return {
    expiresAt: Instant.fromEpochMilliseconds(expiresAtMs).toString(),
    expiresAtMs,
    remainingMs,
    soon: remainingMs <= EXPIRING_SOON_MS,
  }
}

/**
 * Round remaining expiry time to the nearest hour for display.
 * - <= 0ms (eligible, waiting for next active sweep): "Expiring soon"
 * - < 30m (rounds to 0h): "Expires in < 1 hour"
 * - rounds to 1h: "Expires in ~1 hour"
 * - rounds to N >= 2h: "Expires in ~N hours"
 */
export function formatReminderExpiry(remainingMs: number): string {
  if (remainingMs <= 0) return 'Expiring soon'
  const roundedHours = Math.round(remainingMs / HOUR_MS)
  if (roundedHours < 1) return 'Expires in < 1 hour'
  if (roundedHours === 1) return 'Expires in ~1 hour'
  return `Expires in ~${roundedHours} hours`
}

/** Short form for summary callouts, e.g. "~4 hours", "~1 hour", "< 1 hour", "soon". */
export function formatReminderExpiryShort(remainingMs: number): string {
  if (remainingMs <= 0) return 'soon'
  const roundedHours = Math.round(remainingMs / HOUR_MS)
  if (roundedHours < 1) return '< 1 hour'
  if (roundedHours === 1) return '~1 hour'
  return `~${roundedHours} hours`
}

/** Visual urgency tier for an expiring reminder countdown. */
export function reminderExpiryUrgency(remainingMs: number): ReminderExpiryUrgency {
  if (remainingMs <= 1.5 * HOUR_MS) return 'critical'
  if (remainingMs <= 4.5 * HOUR_MS) return 'warning'
  return 'soon'
}
