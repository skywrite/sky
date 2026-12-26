import { assert, test } from '#test'
import type { Need, NeedDue } from '../../../service/handler/needsYou/types.ts'
import { glance, keepPlaces, outdated, restUntil, urgentTitle } from './words.ts'

const need = (id: string, due?: NeedDue): Need => ({
  id,
  version: 'v1',
  kind: 'decision',
  line: { text: id, names: [] },
  via: 'decisions',
  due,
  urgent: false,
  type: 'page',
  href: '/',
})
const due = (at: string, word: string, tone?: NeedDue['tone']): NeedDue => ({ at, word, text: `by ${word}`, tone })

test('glance()', () => {
  const cases: [string, Parameters<typeof glance>, string][] = [
    ['one urgent thing', [{ urgent: 1, rest: 4, until: null }, 'ok'], 'One thing can’t wait.'],
    ['only an agent request', [{ urgent: 0, agents: 1, rest: 0, until: null }, 'ok'], 'One request from an agent.'],
    [
      'agent requests and a deadline',
      [{ urgent: 1, agents: 3, rest: 9, until: null }, 'ok'],
      'Three requests from agents and one urgent item.',
    ],
    ['urgent things and a failed check', [{ urgent: 3, rest: 0, until: null }, 'failed'], 'Three things can’t wait.'],
    [
      'a failed check with nothing found',
      [{ urgent: 0, rest: 0, until: null }, 'failed'],
      'Sky couldn’t finish checking.',
    ],
    ['new messages still being read', [{ urgent: 0, rest: 4, until: null }, 'reading'], 'Four things need you so far.'],
    ['a first reading', [{ urgent: 0, rest: 0, until: null }, 'reading'], 'Sky is reading what came in.'],
    ['a first visit', [{ urgent: 0, rest: 0, until: null }, 'unconnected'], 'Sky can’t see who is waiting on you yet.'],
    ['a clear day', [{ urgent: 0, rest: 0, until: null }, 'ok'], 'Nothing needs you.'],
    [
      'no day started yet',
      [{ urgent: 0, rest: 0, until: null }, 'unbegun'],
      'Start your first day, and Sky will look for what needs you.',
    ],
    ['one thing', [{ urgent: 0, rest: 1, until: 'Thursday' }, 'ok'], 'One thing needs you. It can wait.'],
    ['two things', [{ urgent: 0, rest: 2, until: 'Thursday' }, 'ok'], 'Two things need you. Both can wait.'],
    [
      'many with a deadline',
      [{ urgent: 0, rest: 14, until: 'Thursday' }, 'ok'],
      '14 things need you, none before Thursday.',
    ],
    ['many without one', [{ urgent: 0, rest: 5, until: null }, 'ok'], 'Five things need you. All can wait.'],
  ]
  for (const [given, args, expected] of cases)
    assert({ given, should: 'answer in one sentence', actual: glance(...args), expected })
})

test('outdated()', () => {
  assert({
    given: 'a look five minutes after the last, one after a night, a first one, and none',
    should: 'wait for the look only after a longer break',
    actual: [
      { looking: true, checked: '2026-01-13T15:36:00Z' },
      { looking: true, checked: '2026-01-13T04:10:00Z' },
      { looking: true, checked: null },
      { looking: false, checked: '2026-01-13T04:10:00Z' },
    ].map((report) => outdated(report, '2026-01-13T15:41:00Z')),
    expected: [false, true, true, false],
  })
})

test('urgentTitle() and restUntil()', () => {
  const noon = need('noon', due('2026-01-13 12:00', 'noon'))
  const tonight = need('tonight', due('2026-01-13', 'tonight'))
  const late = need('late', due('2026-01-09', 'Friday', 'late'))
  const thursday = need('thursday', due('2026-01-15', 'Thursday'))
  const february = need('february', due('2026-02-20', 'Feb 20'))
  assert({
    given: 'things due by noon, today, and ones without a time',
    should: 'name the block by the last of them',
    actual: [[noon], [noon, tonight], [noon, need('none')], [late]].map((urgent) => urgentTitle(urgent, '2026-01-13')),
    expected: ['Before Noon', 'Today', 'Can’t Wait', 'Can’t Wait'],
  })
  assert({
    given: 'what can wait',
    should: 'name its first deadline in the coming week, unless one has already passed',
    actual: [[need('none'), february, thursday], [thursday, late], [february], [need('none')]].map((rest) =>
      restUntil(rest, '2026-01-13'),
    ),
    expected: ['Thursday', null, null, null],
  })
})

test('keepPlaces()', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => need(id))
  assert({
    given: 'a newer list without two rows, of which one was settled here',
    should: 'keep that one where it stood and let the other go',
    actual: keepPlaces([a, b, c], [a, d], (id) => id === 'b').map(({ id }) => id),
    expected: ['a', 'b', 'd'],
  })
  assert({
    given: 'the first row settled and nothing left',
    should: 'keep it on top',
    actual: keepPlaces([a, b], [], (id) => id === 'a').map(({ id }) => id),
    expected: ['a'],
  })
})
