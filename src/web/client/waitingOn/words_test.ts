import { assert, test } from '#test'
import type { WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { type Counts, countsOf, firstName, glance } from './words.ts'

const row = (group: WaitingRow['group'], nudged?: true): WaitingRow => ({
  id: 'nda',
  version: 'v1',
  group,
  who: 'Jane Doe',
  what: 'the signed NDA',
  line: { text: 'Jane Doe hasn’t sent the signed NDA.', names: [] },
  via: 'Slack',
  when: { text: 'a day late' },
  note: '',
  facts: [],
  nudged,
})

test('countsOf()', () => {
  assert({
    given: 'things in every state, one of them asked about again',
    should: 'count what is still owed, without what came back',
    actual: countsOf([row('off'), row('off', true), row('quiet'), row('delivered'), row('track')]),
    expected: { off: 2, quiet: 1, nudged: 1, out: 4 },
  })
})

test('glance()', () => {
  const none: Counts = { off: 0, quiet: 0, nudged: 0, out: 0 }
  const cases: [string, Partial<Counts>, Parameters<typeof glance>[1], string][] = [
    ['nobody owes anything', {}, 'ok', 'You aren’t waiting on anyone.'],
    ['one thing on track', { out: 1 }, 'ok', 'One thing is out, and it is on track.'],
    ['two on track', { out: 2 }, 'ok', 'Both are on track.'],
    ['many on track', { out: 7 }, 'ok', 'All seven are on track.'],
    ['one that slipped', { off: 1, out: 1 }, 'ok', 'One thing is out, and it is off track.'],
    ['some that slipped', { off: 2, out: 7 }, 'ok', 'Two of seven are off track.'],
    ['one of many', { off: 1, out: 14 }, 'ok', 'One of 14 is off track.'],
    ['all of them', { off: 3, out: 3 }, 'ok', 'All three are off track.'],
    ['some gone quiet', { quiet: 16, out: 36 }, 'ok', '16 of 36 have gone quiet.'],
    ['both kinds', { off: 9, quiet: 1, out: 41 }, 'ok', 'Nine of 41 are off track, and one has gone quiet.'],
    ['one asked again', { off: 2, nudged: 1, out: 7 }, 'ok', 'Two of seven are off track. You nudged one.'],
    ['all asked again', { off: 2, nudged: 2, out: 7 }, 'ok', 'Two of seven are off track. You nudged both.'],
    ['a first check', { off: 2, out: 7 }, 'first', 'Sky is reading your last two weeks.'],
    ['a failed check', { off: 2, out: 7 }, 'failed', 'Sky couldn’t finish checking.'],
    ['nothing connected', {}, 'unconnected', 'Sky can’t see what others owe you yet.'],
  ]
  for (const [given, counts, state, expected] of cases)
    assert({ given, should: 'answer in a sentence', actual: glance({ ...none, ...counts }, state), expected })
})

test('firstName()', () => {
  assert({
    given: 'a full name',
    should: 'use what people are called by',
    actual: firstName('Jane van der Doe'),
    expected: 'Jane',
  })
})
