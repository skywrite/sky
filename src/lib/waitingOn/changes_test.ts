import { assert, test } from '#test'
import { applyReading } from './changes.ts'
import type { Reading } from './read.ts'
import { added, batchOf, changed, line, owed, step, talk } from './testHelpers.ts'
import type { WaitingItem } from './types.ts'

const isOwner = (name: string) => name === 'Sam Owner'
const none: Reading = { add: [], change: [] }

const asked = line('2026-01-07 09:15', 'Sam Owner', 'Morning! Can you get the NDA signed this week?', {
  file: 'time/2026/W02/01-07/actions/messages/09-15_slack_Jane.md',
  link: 'https://example.slack.com/archives/D111/p1',
})
const promised = line('2026-01-07 09:40', 'jane', 'Yes, you will have it by Friday.')
const batch = batchOf(talk([asked, promised]))
const add = (over: Parameters<typeof added>[0] = {}, items: WaitingItem[] = [], from = batch) =>
  applyReading({ seen: items, items }, { ...none, add: [added(over)] }, from, isOwner)
const change = (over: Parameters<typeof changed>[0], item = owed(), from = batch) =>
  applyReading({ seen: [item], items: [item] }, { ...none, change: [changed(over)] }, from, isOwner)[0]!

test('applyReading() adds what someone owes', () => {
  const [item] = add({
    due: '2026-01-09',
    said: [
      { message: 'm1', kind: 'asked', quote: '“can you get the NDA signed this week”' },
      { message: 'm2', kind: 'promised', quote: 'You can count on me.' },
    ],
  })
  const { steps, ...rest } = item!
  assert({
    given: 'a request and a promise in a conversation',
    should: 'put it on the list under when it began, who owes it and what',
    actual: rest,
    expected: {
      id: '2026-01-07_0915_Jane-Doe-the-signed-NDA',
      who: 'Jane Doe',
      what: 'the signed NDA',
      line: '{who} is sending you the signed NDA.',
      late: '{who} hasn’t sent the signed NDA.',
      state: 'open',
      weight: 'normal',
      due: '2026-01-09',
      check: null,
      hold: null,
    },
  })
  assert({
    given: 'one quote that is in its message and one that is not',
    should: 'keep the first, and use the message’s own words for the other',
    actual: steps,
    expected: [
      {
        kind: 'asked',
        at: '2026-01-07 09:15',
        by: null,
        words: 'can you get the NDA signed this week',
        source: 'Slack',
        talk: 'Slack:dm:D111',
        file: 'time/2026/W02/01-07/actions/messages/09-15_slack_Jane.md',
        link: 'https://example.slack.com/archives/D111/p1',
      },
      {
        kind: 'promised',
        at: '2026-01-07 09:40',
        by: 'Jane Doe',
        words: 'Yes, you will have it by Friday.',
        source: 'Slack',
        talk: 'Slack:dm:D111',
      },
    ],
  })
})

test('applyReading() leaves out what does not hold up', () => {
  const cases: [string, WaitingItem[]][] = [
    ['a message that does not exist', add({ said: [{ message: 'm9', kind: 'asked', quote: 'x' }] })],
    ['something the owner owes', add({ who: 'Sam Owner' })],
    [
      'something that already arrived',
      add({
        said: [
          { message: 'm1', kind: 'asked', quote: 'NDA' },
          { message: 'm2', kind: 'delivered', quote: 'you will have it' },
        ],
      }),
    ],
  ]
  for (const [given, actual] of cases) assert({ given, should: 'not be on the list', actual, expected: [] })
  assert({
    given: 'the same thing twice',
    should: 'be on the list once',
    actual: add({}, add()).map(({ id }) => id),
    expected: ['2026-01-07_0915_Jane-Doe-the-signed-NDA'],
  })
  assert({
    given: 'two things asked for in one message',
    should: 'give each its own id',
    actual: applyReading(
      { seen: [], items: [] },
      { ...none, add: [added(), added({ who: 'John Smith' }), added({ what: 'the signed NDA!!', who: 'Jane  Doe' })] },
      batch,
      isOwner,
    ).map(({ id }) => id),
    expected: [
      '2026-01-07_0915_Jane-Doe-the-signed-NDA',
      '2026-01-07_0915_John-Smith-the-signed-NDA',
      '2026-01-07_0915_Jane-Doe-the-signed-NDA-2',
    ],
  })
})

test('applyReading() knows when to look again', () => {
  const [plain] = add()
  const [early] = add({ check: '2026-01-09 10:00' })
  const [stuck] = add({ state: 'stuck', due: 'soon', line: 'Jane needs a date first.' })
  assert({
    given: 'nobody named a day',
    should: 'use the day the rules give, or a week from the start',
    actual: [plain!.check, early!.check],
    expected: ['2026-01-14', '2026-01-09'],
  })
  assert({
    given: 'something new that waits for the owner, a due day that is no date, and a sentence without a name',
    should: 'keep the first and replace the others',
    actual: [stuck!.state, stuck!.due, stuck!.check, stuck!.line],
    expected: ['stuck', null, '2026-01-14', '{who} owes you the signed NDA.'],
  })
})

test('applyReading() keeps up with what changed', () => {
  const later = batchOf(
    talk([
      line('2026-01-08 10:00', 'jane', 'Legal needs until Monday.'),
      line('2026-01-08 10:05', 'jane', 'Here it is, signed.'),
      line('2026-01-08 10:10', 'jane', 'Which address goes on it?'),
    ]),
  )
  const moved = change(
    { due: '2026-01-12', said: [{ message: 'm1', kind: 'moved', quote: 'until Monday' }] },
    owed(),
    later,
  )
  assert({
    given: 'another day',
    should: 'keep the new day and what was said',
    actual: [moved.due, moved.steps.map(({ kind }) => kind), moved.steps.at(-1)!.by],
    expected: ['2026-01-12', ['asked', 'promised', 'moved'], 'Jane Doe'],
  })
  const signed = { message: 'm2', kind: 'delivered' as const, quote: 'signed' }
  assert({
    given: 'it arrived',
    should: 'check it off with the message that says so, without a reason of Sky’s own',
    actual: change({ state: 'delivered', why: 'She sent it', said: [signed] }, owed({ why: 'old' }), later),
    expected: {
      ...owed(),
      state: 'delivered',
      steps: [...owed().steps, { ...step('delivered', '2026-01-08 10:05', 'Jane Doe', 'signed') }],
    },
  })
  assert({
    given: 'no message says it is over',
    should: 'check it off only with a reason',
    actual: [change({ state: 'dropped' }).state, change({ state: 'dropped', why: 'No word for two weeks' })],
    expected: ['open', owed({ state: 'dropped', why: 'No word for two weeks' })],
  })
  const question = { message: 'm3', kind: 'stuck' as const, quote: 'Which address' }
  assert({
    given: 'a question for the owner on something they put off',
    should: 'bring it back',
    actual: [
      change({ state: 'stuck', said: [question] }, owed({ hold: '2026-01-12' }), later).hold,
      change({}, owed({ hold: '2026-01-12' }), later).hold,
    ],
    expected: [null, '2026-01-12'],
  })
})

test('applyReading() respects what happened meanwhile', () => {
  const seen = owed()
  const taken = owed({ state: 'delivered', steps: [...seen.steps, step('delivered', '2026-01-08 08:00', null)] })
  const news = batchOf(talk([line('2026-01-08 10:00', 'jane', 'Still on it.')]))
  assert({
    given: 'the owner checked it off while Sky was reading',
    should: 'leave it checked off',
    actual: applyReading(
      { seen: [seen], items: [taken] },
      { ...none, change: [changed({ said: [{ message: 'm1', kind: 'news', quote: 'Still on it' }] })] },
      news,
      isOwner,
    ),
    expected: [taken],
  })

  const nudged = owed({
    steps: [...seen.steps, step('nudged', '2026-01-12 09:00', null, 'How is the NDA coming along?')],
  })
  const echo = (at: string) =>
    change(
      { said: [{ message: 'm1', kind: 'nudged', quote: 'How is the NDA' }] },
      nudged,
      batchOf(talk([line(at, 'Sam Owner', 'How is the NDA coming along?')])),
    ).steps.length
  assert({
    given: 'the note Sky sent, read again in the messenger, and one the owner wrote there the next day',
    should: 'count the first once and the second as new',
    actual: [echo('2026-01-12 09:01'), echo('2026-01-13 09:00')],
    expected: [3, 4],
  })
})

test('applyReading() reads meeting notes', () => {
  const notes = talk([line('2026-01-07 14:00', 'Jane Doe & John Smith', '- Jane sends the NDA by Friday')], {
    id: 'Meeting:time/2026/W02/01-07/actions/meetings/14-00_Zoom_Planning.md',
    source: 'Meeting',
    person: undefined,
    place: undefined,
  })
  const by = (kind: 'asked' | 'promised') =>
    add({ said: [{ message: 'm1', kind, quote: 'Jane sends the NDA' }] }, [], batchOf(notes))[0]!.steps[0]!.by
  assert({
    given: 'notes, which nobody in particular wrote',
    should: 'take a request as the owner’s and a promise as the other person’s',
    actual: [by('asked'), by('promised')],
    expected: [null, 'Jane Doe'],
  })
})
