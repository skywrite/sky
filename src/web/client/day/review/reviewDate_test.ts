import { assert, test } from '#test'
import { reviewHeadingDate, reviewShortDate, reviewWeekdayDate } from './reviewDate.ts'

test('reviewHeadingDate formats same-year, cross-year, yesterday, and fallback values', () => {
  assert({
    given: 'yesterday within the same year',
    should: 'omit the year and mark Yesterday',
    actual: reviewHeadingDate('2030-06-17', '2030-06-18'),
    expected: { full: 'Monday, June 17', relative: 'Yesterday' },
  })
  assert({
    given: 'an older day in the same year',
    should: 'omit the year and relative label',
    actual: reviewHeadingDate('2030-06-14', '2030-06-18'),
    expected: { full: 'Friday, June 14', relative: null },
  })
  assert({
    given: 'a day from a previous year',
    should: 'include the year and mark Yesterday across New Year',
    actual: reviewHeadingDate('2029-12-31', '2030-01-01'),
    expected: { full: 'Monday, December 31, 2029', relative: 'Yesterday' },
  })
  assert({
    given: 'an invalid date string',
    should: 'fall back safely without throwing',
    actual: reviewHeadingDate('not-a-date', '2030-06-18'),
    expected: { full: 'not-a-date', relative: null },
  })
})

test('reviewShortDate and reviewWeekdayDate format dates cleanly', () => {
  assert({
    given: 'a YYYY-MM-DD date',
    should: 'format compact month-day and weekday labels',
    actual: [reviewShortDate('2030-06-17'), reviewWeekdayDate('2030-06-18')],
    expected: ['Jun 17', 'Tue, Jun 18'],
  })
})
