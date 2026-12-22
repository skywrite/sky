import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { FinishedUpdate } from '../../../../lib/upgrade/updateLog.ts'
import { dayName, migrationLines, updateDays } from './updateDays.ts'

const update = (at: string): FinishedUpdate => ({
  id: at,
  at: Instant.from(at).epochMilliseconds,
  from: 'a'.repeat(40),
  to: 'b'.repeat(40),
  files: 1,
  migration: 'off',
})

test('Updates are grouped by the day they finished on where the reader is', () => {
  const days = updateDays(
    [update('2030-01-16T09:05:00Z'), update('2030-01-16T07:30:00Z'), update('2030-01-15T23:00:00Z')],
    'America/Chicago',
  )
  assert({
    given: 'three updates that fall on two days in Chicago and on two other days in UTC',
    should: 'name each local day once, with its times in order',
    actual: days.map(({ ymd, updates }) => [ymd, updates.map(({ time }) => time)]),
    expected: [
      ['2030-01-16', ['3:05', '1:30']],
      ['2030-01-15', ['17:00']],
    ],
  })
})

test('A day is named the way people say it', () => {
  assert({
    given: 'days from today back to last year',
    should: 'use Today, Yesterday, the weekday within a week, then the date',
    actual: ['2030-01-16', '2030-01-15', '2030-01-10', '2030-01-09', '2029-12-31'].map((day) =>
      dayName(day, '2030-01-16'),
    ),
    expected: ['Today', 'Yesterday', 'Thursday', 'Jan 9', 'Dec 31 2029'],
  })
})

test('A migration is told from the exact changes the updater made', () => {
  const rename = (from: string, to: string, within = '') => ({ kind: 'key' as const, from, to, within })
  assert({
    given: 'a moved folder, one field renamed in two places, and a migration with many changes',
    should: 'say each change once, count the notes and count the changes it leaves out',
    actual: [
      migrationLines({
        notes: 1,
        changes: [
          { kind: 'move', from: 'streaks', to: 'habits' },
          rename('Done', 'Outcome', 'a'),
          rename('Done', 'Outcome', 'b'),
        ],
      }),
      migrationLines({ notes: 11, changes: [1, 2, 3, 4, 5, 6].map((n) => rename(`Old ${n}`, `New ${n}`)) }),
      migrationLines({ notes: 0, changes: [] }),
    ],
    expected: [
      { lines: ['“streaks” moved to “habits”', '“Done” is now “Outcome”'], rest: ['1 note'] },
      {
        lines: ['“Old 1” is now “New 1”', '“Old 2” is now “New 2”', '“Old 3” is now “New 3”', '“Old 4” is now “New 4”'],
        rest: ['2 more', '11 notes'],
      },
      { lines: [], rest: [] },
    ],
  })
})
