import { assert, test } from '#test'
import { isWhen, whenText } from './whenText.ts'

test('whenText', () => {
  const today = '2026-01-01'
  assert({
    given: 'a morning, noon and midnight today, and a time yesterday across a year end',
    should: 'say the day by name and the time as a clock on the wall reads it',
    actual: ['2026-01-01 08:43', '2026-01-01 12:05', '2026-01-01 00:30', '2025-12-31 21:15'].map((when) =>
      whenText(when, today),
    ),
    expected: ['Today, 8:43 AM', 'Today, 12:05 PM', 'Today, 12:30 AM', 'Yesterday, 9:15 PM'],
  })
  assert({
    given: 'any other day, or no known today',
    should: 'keep the date as sky writes it',
    actual: [whenText('2025-03-15 14:00', today), whenText('2026-01-01 08:43', null)],
    expected: ['2025-03-15 · 2:00 PM', '2026-01-01 · 8:43 AM'],
  })
  assert({
    given: 'a time past midnight on an unfinished day',
    should: "keep the notebook's own hours",
    actual: whenText('2026-01-01 25:30', today),
    expected: 'Today, 25:30',
  })
  assert({
    given: 'something that is not a time',
    should: 'show it as it was typed',
    actual: ['', 'tomorrow', '2026-02-30 09:00'].map((when) => whenText(when, today)),
    expected: ['', 'tomorrow', '2026-02-30 09:00'],
  })
})

test('isWhen', () => {
  assert({
    given: 'real days with a clock time, extended hours and stray spaces included',
    should: 'accept them',
    actual: ['2026-01-27 09:30', '2026-01-27 9:30', '2026-01-27 25:30', ' 2024-02-29 00:00 '].map(isWhen),
    expected: [true, true, true, true],
  })
  assert({
    given: 'nothing, half a time, a minute past 59 and a day its month does not have',
    should: 'refuse them',
    actual: ['', '2026-01-27', '2026-01-27 9', '2026-01-27 09:75', '2026-02-30 09:30'].map(isWhen),
    expected: [false, false, false, false, false],
  })
})
