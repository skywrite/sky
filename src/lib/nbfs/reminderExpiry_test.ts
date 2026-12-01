import { assert, test } from '#test'
import { Instant, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  activeDayGraceFloorMs,
  computeReminderExpiry,
  DAY_MS,
  dayStartedEpochMs,
  formatReminderExpiry,
  formatReminderExpiryShort,
  HOUR_MS,
  reminderExpiryUrgency,
  snapOutOfQuietHours,
} from './reminderExpiry.ts'

test('computeReminderExpiry honors rolling 3-day window, 6-hour active-day grace floor, and quiet hours', () => {
  const tz = 'America/Chicago'
  // Reminder added Monday 10:00 -> raw 72h expiry is Thursday 10:00
  const createdAtMs = new ZonedDateTime({ date: '2031-04-07', time: '10:00', timezone: tz }).epochMilliseconds
  // Thursday auto-started at 02:00 while owner slept; owner woke up and became active at 08:00 -> grace floor is 14:00
  const dayStartedMs = dayStartedEpochMs('2031-04-10', '02:00', tz)!
  const dayFirstActiveMs = new ZonedDateTime({ date: '2031-04-10', time: '08:00', timezone: tz }).epochMilliseconds
  // Current time: Thursday 10:00 (raw 72h reached, but 4 hours left in the 6h active-day grace window)
  const nowMs = new ZonedDateTime({ date: '2031-04-10', time: '10:00', timezone: tz }).epochMilliseconds

  const expiry = computeReminderExpiry({
    createdAtMs,
    expireDays: 3,
    nowMs,
    timezone: tz,
    dayStartedMs,
    dayFirstActiveMs,
  })

  const expectedExpungeMs = new ZonedDateTime({ date: '2031-04-10', time: '14:00', timezone: tz }).epochMilliseconds
  assert({
    given: 'a 3-day reminder whose raw 72h lands inside an auto-started morning grace window',
    should: 'anchor the 6-hour grace floor to first active time and report 4 hours left',
    actual: {
      expiresAtMs: expiry.expiresAtMs,
      remainingHours: expiry.remainingMs / HOUR_MS,
      soon: expiry.soon,
      label: formatReminderExpiry(expiry.remainingMs),
      urgency: reminderExpiryUrgency(expiry.remainingMs),
      graceFloor: activeDayGraceFloorMs(dayStartedMs, dayFirstActiveMs),
    },
    expected: {
      expiresAtMs: expectedExpungeMs,
      remainingHours: 4,
      soon: true,
      label: 'Expires in ~4 hours',
      urgency: 'warning',
      graceFloor: expectedExpungeMs,
    },
  })
})

test('snapOutOfQuietHours pushes overnight timestamps to 07:00 local time', () => {
  const tz = 'America/Chicago'
  const lateNight = new ZonedDateTime({ date: '2031-04-10', time: '23:15', timezone: tz }).epochMilliseconds
  const earlyMorning = new ZonedDateTime({ date: '2031-04-11', time: '02:30', timezone: tz }).epochMilliseconds
  const daytime = new ZonedDateTime({ date: '2031-04-11', time: '14:00', timezone: tz }).epochMilliseconds
  const nextMorningSeven = new ZonedDateTime({ date: '2031-04-11', time: '07:00', timezone: tz }).epochMilliseconds

  assert({
    given: 'late-night, early-morning, and daytime instants',
    should: 'snap [22:00, 07:00) to 07:00 and leave daytime instants untouched',
    actual: [
      snapOutOfQuietHours(lateNight, tz),
      snapOutOfQuietHours(earlyMorning, tz),
      snapOutOfQuietHours(daytime, tz),
    ],
    expected: [nextMorningSeven, nextMorningSeven, daytime],
  })
})

test('computeReminderExpiry keeps brand-new reminders out of the 24-hour soon window', () => {
  const tz = 'UTC'
  const nowMs = Instant.from('2031-04-10T10:00:00Z').epochMilliseconds
  const fresh = computeReminderExpiry({
    createdAtMs: nowMs,
    expireDays: 3,
    nowMs,
    timezone: tz,
    dayStartedMs: Instant.from('2031-04-10T08:00:00Z').epochMilliseconds,
    dayFirstActiveMs: Instant.from('2031-04-10T08:00:00Z').epochMilliseconds,
  })
  const dropping = computeReminderExpiry({
    createdAtMs: nowMs - (3 * DAY_MS - 18 * HOUR_MS),
    expireDays: 3,
    nowMs,
    timezone: tz,
    dayStartedMs: Instant.from('2031-04-10T08:00:00Z').epochMilliseconds,
    dayFirstActiveMs: Instant.from('2031-04-10T08:00:00Z').epochMilliseconds,
  })

  assert({
    given: 'a freshly added reminder and one 18 hours away from expiring',
    should: 'mark only the reminder within 24 hours as soon',
    actual: [fresh.soon, dropping.soon, formatReminderExpiry(dropping.remainingMs)],
    expected: [false, true, 'Expires in ~21 hours'], // 10:00 + 18h = 04:00 next day -> snapped to 07:00 -> 21h
  })
})

test('formatReminderExpiry rounds to the nearest hour and clamps near-zero and overdue values cleanly', () => {
  assert({
    given: 'remaining durations across overdue, sub-hour, single-hour, and multi-hour windows',
    should: 'round to the nearest hour without emitting ~0 hours or pluralizing 1 hour',
    actual: [
      formatReminderExpiry(-5 * 60_000),
      formatReminderExpiry(0),
      formatReminderExpiry(20 * 60_000),
      formatReminderExpiry(40 * 60_000),
      formatReminderExpiry(80 * 60_000),
      formatReminderExpiry(3.6 * HOUR_MS),
      formatReminderExpiry(4.4 * HOUR_MS),
      formatReminderExpiryShort(20 * 60_000),
      formatReminderExpiryShort(65 * 60_000),
      formatReminderExpiryShort(4 * HOUR_MS),
      formatReminderExpiryShort(-1),
      reminderExpiryUrgency(60 * 60_000),
      reminderExpiryUrgency(4 * HOUR_MS),
      reminderExpiryUrgency(12 * HOUR_MS),
    ],
    expected: [
      'Expiring soon',
      'Expiring soon',
      'Expires in < 1 hour',
      'Expires in ~1 hour',
      'Expires in ~1 hour',
      'Expires in ~4 hours',
      'Expires in ~4 hours',
      '< 1 hour',
      '~1 hour',
      '~4 hours',
      'soon',
      'critical',
      'warning',
      'soon',
    ],
  })
})
