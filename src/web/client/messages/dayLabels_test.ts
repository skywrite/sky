import { assert, test } from '#test'
import { daySpan, longDay, monthDay } from './dayLabels.ts'

test({ name: 'message page - a day reads as words' }, () => {
  assert({
    given: 'a day, and a span of one day and of several',
    should: 'name the weekday and the month without a leading zero',
    actual: [
      monthDay('2026-03-09'),
      longDay('2026-03-09'),
      daySpan('2026-03-09', '2026-03-09'),
      daySpan('2026-03-09', '2026-03-12'),
    ],
    expected: ['Mar 9', 'Monday, March 9', 'Monday Mar 9', 'Monday Mar 9 to Thursday Mar 12'],
  })
})
