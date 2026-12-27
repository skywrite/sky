import { assert, test } from '#test'
import { plainDateToChartDate } from './chartDate.ts'
import { findVisibleExtrema } from './extrema.ts'

test('findVisibleExtrema picks latest ties, skips nulls, and respects zoomed xDomain', () => {
  const rows = [
    { date: plainDateToChartDate('2030-06-01'), value: 78.2, formattedValue: '78.2 kg' },
    { date: plainDateToChartDate('2030-06-03'), value: null, formattedValue: 'No entry' },
    { date: plainDateToChartDate('2030-06-05'), value: 76.5, formattedValue: '76.5 kg' },
    { date: plainDateToChartDate('2030-06-08'), value: 78.2, formattedValue: '78.2 kg' },
    { date: plainDateToChartDate('2030-06-12'), value: 76.9, formattedValue: '76.9 kg' },
  ]

  const all = findVisibleExtrema(rows)
  assert({
    given: 'a series with nulls and a tied maximum',
    should: 'return the minimum and the most recent tied maximum',
    actual: [all?.min.formattedValue, all?.max.formattedValue, all?.max.date.getDate()],
    expected: ['76.5 kg', '78.2 kg', 8],
  })

  const zoomed = findVisibleExtrema(rows, [plainDateToChartDate('2030-06-06'), plainDateToChartDate('2030-06-12')])
  assert({
    given: 'a zoomed window excluding the earlier low',
    should: 'recompute min and max within the visible domain',
    actual: [zoomed?.min.formattedValue, zoomed?.max.formattedValue],
    expected: ['76.9 kg', '78.2 kg'],
  })

  const flat = findVisibleExtrema([
    { date: plainDateToChartDate('2030-06-01'), value: 77, formattedValue: '77 kg' },
    { date: plainDateToChartDate('2030-06-02'), value: 77, formattedValue: '77 kg' },
  ])
  assert({
    given: 'identical observations with no spread',
    should: 'omit extrema callouts',
    actual: flat,
    expected: null,
  })
})
