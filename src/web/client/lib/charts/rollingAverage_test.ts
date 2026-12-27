import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { trailingAverage } from './rollingAverage.ts'

test('trailingAverage excludes missing days, preserves long gaps, and respects explicit zeroes', () => {
  const days = (values: Array<number | null>) =>
    values.map((value, index) => ({
      date: new PlainDate('2030-06-01').addDays(index).ymd,
      value,
    }))

  const sparse = trailingAverage(days([10, null, 20]))
  assert({
    given: 'fewer than three recorded observations',
    should: 'omit the trend overlay entirely',
    actual: sparse,
    expected: [null, null, null],
  })

  const withZeroes = trailingAverage(days([0, 6, null, 3]), { windowDays: 3, minPoints: 2 })
  assert({
    given: 'recorded zeroes alongside missing days',
    should: 'include explicit zeroes in the denominator while ignoring null gaps',
    actual: withZeroes,
    expected: [null, 3, 3, 4.5],
  })

  const withLongGap = trailingAverage(days([10, 12, 14, null, null, null, null, null, null, null, null, null, 20]), {
    windowDays: 7,
    minPoints: 2,
    maxGapDays: 4,
  })
  assert({
    given: 'an unlogged stretch longer than maxGapDays',
    should: 'break the moving average to null across the gap',
    actual: withLongGap[8],
    expected: null,
  })
})
