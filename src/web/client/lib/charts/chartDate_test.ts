import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { chartDateToPlainDate, plainDateToChartDate } from './chartDate.ts'

test('chartDate round-trips calendar dates across DST and year boundaries without shifting days', () => {
  const samples = ['2030-01-01', '2030-03-10', '2030-06-18', '2030-11-03', '2030-12-31']
  const roundTripped = samples.map((ymd) => chartDateToPlainDate(plainDateToChartDate(ymd)).ymd)
  assert({
    given: 'YYYY-MM-DD dates spanning winter, spring DST, summer, fall DST, and year end',
    should: 'round-trip back to the exact same PlainDate calendar day',
    actual: roundTripped,
    expected: samples,
  })

  const fromPlain = chartDateToPlainDate(plainDateToChartDate(new PlainDate('2030-06-18')))
  assert({
    given: 'a PlainDate instance',
    should: 'convert cleanly and round-trip to the same date',
    actual: fromPlain.ymd,
    expected: '2030-06-18',
  })
})
