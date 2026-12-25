import { assert, test } from '#test'
import { evidenceOf } from './read.ts'
import { batchOf, line, owed, step, talk } from './testHelpers.ts'

test('evidenceOf()', () => {
  const chat = talk([
    line('2026-01-07 09:15', 'Sam Owner', 'Can you get the NDA signed?'),
    line('2026-01-07 09:40', 'Jane Doe', 'Yes.'),
  ])
  const notes = talk([line('2026-01-07 14:00', 'Jane Doe', '- Jane sends the NDA')], {
    source: 'Meeting',
    about: 'Jane Doe',
  })
  const batch = batchOf(chat, notes)
  batch.talks[0]!.earlier = [line('2026-01-06 09:00', 'Jane Doe', 'y'.repeat(400))]
  const long = owed({
    steps: [
      ...owed().steps,
      step('news', '2026-01-08 09:00', 'Jane Doe', 'Still with legal.'),
      step('nudged', '2026-01-08 15:00', null, 'Any news?'),
    ],
  })
  const forgotten = owed({ state: 'delivered', steps: [step('delivered', '2025-12-20 09:00', 'Jane Doe', 'Here.')] })
  const { now, list, conversations, meetings, ...rest } = evidenceOf({
    now: '2026-01-08 16:00',
    items: [forgotten, long],
    batch,
    more: false,
  })
  assert({
    given: 'a list with something long closed',
    should: 'show only the rest, how it began and where it stands',
    actual: [now, list],
    expected: [
      'Thu 2026-01-08 16:00',
      [
        {
          id: 'w2',
          who: 'Jane Doe',
          what: 'the signed NDA',
          state: 'open',
          weight: 'normal',
          due: '2026-01-09',
          check: null,
          said: [
            'asked Wed 2026-01-07 09:15, the owner: Can you get the NDA signed this week?',
            'news Thu 2026-01-08 09:00, Jane Doe: Still with legal.',
            'nudged Thu 2026-01-08 15:00, the owner: Any news?',
          ],
        },
      ],
    ],
  })
  assert({
    given: 'a conversation and a meeting',
    should: 'say who wrote what, and keep old messages short',
    actual: [
      conversations.map(({ in: where, earlier, new: fresh }) => [where, earlier.map((each) => each.length), fresh]),
      meetings,
      rest,
    ],
    expected: [
      [
        [
          'Slack, direct message',
          [331],
          [
            { message: 'm1', at: 'Wed 2026-01-07 09:15', from: 'the owner', text: 'Can you get the NDA signed?' },
            { message: 'm2', at: 'Wed 2026-01-07 09:40', from: 'Jane Doe', text: 'Yes.' },
          ],
        ],
      ],
      [{ message: 'm3', at: 'Wed 2026-01-07 14:00', who: 'Jane Doe', notes: '- Jane sends the NDA' }],
      {},
    ],
  })
})
