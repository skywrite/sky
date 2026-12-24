import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { FinishedUpdate } from '../../../../lib/upgrade/updateLog.ts'
import { awaitingSummary, dayName, daySubtitle, migrationDetails, undescribed, updateDays } from './updateDays.ts'

const update = (at: string, extra: Partial<FinishedUpdate> = {}): FinishedUpdate => ({
  id: at,
  at: Instant.from(at).epochMilliseconds,
  from: 'a'.repeat(40),
  to: 'b'.repeat(40),
  files: 1,
  migration: 'off',
  ...extra,
})

test('Updates are grouped by the day they finished on where the reader is', () => {
  const days = updateDays(
    [update('2030-01-16T09:05:00Z'), update('2030-01-16T07:30:00Z'), update('2030-01-15T23:00:00Z')],
    'America/Chicago',
  )
  assert({
    given: 'three updates that fall on two days in Chicago and on two other days in UTC',
    should: 'name each local day once, with zero-padded times in order',
    actual: days.map(({ ymd, updates }) => [ymd, updates.map(({ time }) => time)]),
    expected: [
      ['2030-01-16', ['03:05', '01:30']],
      ['2030-01-15', ['17:00']],
    ],
  })
})

test('A day is named the way people say it, with a calendar subtitle only for relative names', () => {
  const sample = ['2030-01-16', '2030-01-15', '2030-01-10', '2030-01-09', '2029-12-31']
  assert({
    given: 'days from today back to last year',
    should: 'use Today, Yesterday, the weekday within a week, then the date without repeating it',
    actual: [sample.map((day) => dayName(day, '2030-01-16')), sample.map((day) => daySubtitle(day, '2030-01-16'))],
    expected: [
      ['Today', 'Yesterday', 'Thursday', 'Jan 9', 'Dec 31 2029'],
      ['Jan 16', 'Jan 15', 'Jan 10', null, null],
    ],
  })
})

test('A migration deduplicates changes, caps at four, and keeps note counts', () => {
  const rename = (from: string, to: string) => ({ kind: 'key' as const, from, to })
  assert({
    given: 'a moved folder, one field renamed twice, a migration with six changes, and an empty migration',
    should: 'keep each unique change once, count omitted changes, and keep note counts',
    actual: [
      migrationDetails({
        notes: 1,
        changes: [
          { kind: 'move', from: 'streaks', to: 'habits' },
          rename('Done', 'Outcome'),
          rename('Done', 'Outcome'),
        ],
      }),
      migrationDetails({ notes: 11, changes: [1, 2, 3, 4, 5, 6].map((n) => rename(`Old ${n}`, `New ${n}`)) }),
      migrationDetails({ notes: 0, changes: [] }),
    ],
    expected: [
      {
        changes: [
          { kind: 'move', from: 'streaks', to: 'habits' },
          { kind: 'key', from: 'Done', to: 'Outcome' },
        ],
        more: 0,
        notes: 1,
      },
      {
        changes: [
          { kind: 'key', from: 'Old 1', to: 'New 1' },
          { kind: 'key', from: 'Old 2', to: 'New 2' },
          { kind: 'key', from: 'Old 3', to: 'New 3' },
          { kind: 'key', from: 'Old 4', to: 'New 4' },
        ],
        more: 2,
        notes: 11,
      },
      { changes: [], more: 0, notes: 0 },
    ],
  })
})

test('Legacy headlines still count as described for warnings while awaiting structured migration', () => {
  const fresh = update('2030-01-16T10:00:00Z')
  const legacy = update('2030-01-16T09:00:00Z', { news: ['Old headline'] })
  const structured = update('2030-01-16T08:00:00Z', {
    summary: { abilities: [], improved: 'Starting a new day no longer hangs.' },
  })
  const check = update('2030-01-16T07:00:00Z', { files: 0 })
  assert({
    given: 'fresh, legacy news-only, structured, and zero-file updates',
    should: 'flag only fresh as undescribed while keeping legacy in awaitingSummary for background migration',
    actual: [
      [fresh, legacy, structured, check].map(undescribed),
      [fresh, legacy, structured, check].map(awaitingSummary),
    ],
    expected: [
      [true, false, false, false],
      [true, true, false, false],
    ],
  })
})
