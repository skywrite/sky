import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { nextWorkday, standingOf } from './standing.ts'
import { owed, step } from './testHelpers.ts'
import type { WaitingItem } from './types.ts'

test('standingOf()', () => {
  const quiet = { due: null, check: '2026-01-12' }
  const asked = (at: string) => ({ steps: [...owed().steps, step('nudged', at, null, 'How is it going?')] })
  const cases: [string, Partial<WaitingItem>, string, ReturnType<typeof standingOf>][] = [
    ['the day it is due', {}, '2026-01-09 18:00', { is: 'track', rests: null }],
    ['the day after', {}, '2026-01-10 00:10', { is: 'off', rests: null }],
    ['a time that has passed', { due: '2026-01-09 12:00' }, '2026-01-09 12:01', { is: 'off', rests: null }],
    ['a time still to come', { due: '2026-01-09 12:00' }, '2026-01-09 11:59', { is: 'track', rests: null }],
    ['no day, and time left', quiet, '2026-01-11 09:00', { is: 'track', rests: null }],
    ['no day, and no word for too long', quiet, '2026-01-12 09:00', { is: 'quiet', rests: null }],
    ['put off to Monday', { hold: '2026-01-12' }, '2026-01-10 09:00', { is: 'track', rests: '2026-01-12' }],
    ['that Monday', { hold: '2026-01-12' }, '2026-01-12 09:00', { is: 'off', rests: null }],
    ['asked again on a Friday', asked('2026-01-09 16:00'), '2026-01-11 09:00', { is: 'off', rests: '2026-01-12' }],
    ['no answer by Monday', asked('2026-01-09 16:00'), '2026-01-12 09:00', { is: 'off', rests: null }],
  ]
  for (const [given, over, now, expected] of cases)
    assert({ given, should: 'say where it stands', actual: standingOf(owed(over), new PlainDateTime(now)), expected })
})

test('nextWorkday()', () => {
  assert({
    given: 'a Thursday, a Friday and a Sunday',
    should: 'skip the weekend',
    actual: ['2026-01-08', '2026-01-09', '2026-01-11'].map(nextWorkday),
    expected: ['2026-01-09', '2026-01-12', '2026-01-12'],
  })
})
