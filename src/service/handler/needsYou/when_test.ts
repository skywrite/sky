import { assert, test } from '#test'
import { dueOf } from '#universal/dates/dueOf.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { daytime, requestTime, sayDue, workCreated } from './when.ts'

// A Tuesday
const now = new ZonedDateTime('2026-01-13 09:41', 'America/Chicago')

test('Request times use the notebook zone at the time of the event', () => {
  const utc = '2026-07-13 03:10'
  const epoch = new ZonedDateTime(utc, 'UTC').epochMilliseconds
  const local = { label: 'Requested', at: '2026-07-12 22:10' }
  assert({
    given: 'timestamps from multiple sources, a legacy work ID and invalid inputs',
    should: 'convert across midnight, keep local creation times distinct and skip unusable times',
    actual: [
      requestTime('Requested', utc, now),
      requestTime('Requested', '2026-07-13T03:10:01.123Z', now),
      requestTime('Requested', epoch, now),
      workCreated('2026-01-12_14-05-10_Atlas'),
      requestTime('Requested', 'unavailable', now),
      workCreated('2026-02-31_99-20-10_Atlas'),
      workCreated('atlas'),
    ],
    expected: [local, local, local, { label: 'Work created', at: '2026-01-12 14:05' }, undefined, undefined, undefined],
  })
})

test('dueOf()', () => {
  const cases: [string, string | null | undefined, string | null][] = [
    ['a day', '2026-01-15', '2026-01-15'],
    ['a day and a time', ' 2026-01-13 11:00 ', '2026-01-13 11:00'],
    ['a day that does not exist', '2026-02-30', null],
    ['a time that does not exist', '2026-01-13 24:10', null],
    ['words', 'end of the week', null],
    ['nothing', null, null],
  ]
  for (const [given, value, expected] of cases)
    assert({ given, should: 'keep only a real deadline', actual: dueOf(value), expected })
})

test('daytime()', () => {
  const cases: [string, string, string][] = [
    ['a day under way', '2026-01-13 09:41', '2026-01-13 09:41'],
    ['a day still open late at night', '2026-01-13 27:59', '2026-01-13 27:59'],
    ['the morning after, not started yet', '2026-01-13 28:00', '2026-01-14 04:00'],
    ['three days without a started one', '2026-01-13 81:30', '2026-01-16 09:30'],
  ]
  for (const [given, at, expected] of cases)
    assert({
      given,
      should: 'be the day a person would call today',
      actual: daytime(new ZonedDateTime(at, 'America/Chicago')).plainDateTime.toString(),
      expected,
    })
})

test('sayDue()', () => {
  const cases: [string, string, { text: string; word: string; tone?: string }][] = [
    ['later today', '2026-01-13 11:00', { text: 'by 11:00', word: '11:00', tone: 'soon' }],
    ['noon', '2026-01-13 12:00', { text: 'by noon', word: 'noon', tone: 'soon' }],
    ['today without a time', '2026-01-13', { text: 'by tonight', word: 'tonight', tone: 'soon' }],
    ['a time that has passed', '2026-01-13 08:30', { text: 'was due 8:30', word: '8:30', tone: 'late' }],
    ['yesterday', '2026-01-12', { text: 'was due yesterday', word: 'Monday', tone: 'late' }],
    ['a few days ago', '2026-01-09', { text: 'was due Fri', word: 'Friday', tone: 'late' }],
    ['long ago', '2025-12-30', { text: 'was due Dec 30', word: 'Dec 30', tone: 'late' }],
    ['tomorrow', '2026-01-14 09:00', { text: 'by tomorrow', word: 'tomorrow' }],
    ['this week', '2026-01-15', { text: 'by Thu', word: 'Thursday' }],
    ['the same weekday next week', '2026-01-20', { text: 'by Jan 20', word: 'Jan 20' }],
  ]
  for (const [given, at, expected] of cases)
    assert({ given, should: 'say it the way a person would', actual: sayDue(at, now), expected: { at, ...expected } })
})
