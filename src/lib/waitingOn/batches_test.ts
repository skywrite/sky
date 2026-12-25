import { assert, test } from '#test'
import { batchesOf } from './batches.ts'
import { line, talk } from './testHelpers.ts'

test('batchesOf()', () => {
  const old = line('2025-12-20 09:00', 'Jane Doe', 'long ago')
  const first = line('2026-01-07 09:00', 'Sam Owner', 'aaaa')
  const second = line('2026-01-07 11:00', 'Jane Doe', 'bbbb')
  const between = line('2026-01-07 10:00', 'Alex Roe', 'cccc')
  const chat = talk([old, first, second])
  const other = talk([between], { id: 'Slack:dm:D222', person: 'Alex Roe' })
  const show = (limit?: number, read: Record<string, string[]> = {}) =>
    batchesOf([chat, other], read, '2026-01-01', limit).map(({ through, talks }) => ({
      through,
      talks: talks.map(({ talk: { id }, earlier, fresh }) => [
        id,
        earlier.map(({ words }) => words),
        fresh.map(({ ref, line: { words } }) => `${ref} ${words}`),
      ]),
    }))
  assert({
    given: 'two conversations',
    should: 'read them as one batch, with what came before the days that count for context',
    actual: show(),
    expected: [
      {
        through: '2026-01-07 11:00',
        talks: [
          ['Slack:dm:D111', ['long ago'], ['m1 aaaa', 'm3 bbbb']],
          ['Slack:dm:D222', [], ['m2 cccc']],
        ],
      },
    ],
  })
  assert({
    given: 'more than fits',
    should: 'cut by time, so a question always comes before its answer',
    actual: show(8),
    expected: [
      {
        through: '2026-01-07 10:00',
        talks: [
          ['Slack:dm:D111', ['long ago'], ['m1 aaaa']],
          ['Slack:dm:D222', [], ['m2 cccc']],
        ],
      },
      { through: '2026-01-07 11:00', talks: [['Slack:dm:D111', ['long ago', 'aaaa'], ['m1 bbbb']]] },
    ],
  })
  assert({
    given: 'messages read before',
    should: 'read each once',
    actual: [
      show(undefined, { 'Slack:dm:D111': [first.key], 'Slack:dm:D222': [between.key] }),
      show(undefined, { 'Slack:dm:D111': [first.key, second.key], 'Slack:dm:D222': [between.key] }),
    ],
    expected: [[{ through: '2026-01-07 11:00', talks: [['Slack:dm:D111', ['long ago', 'aaaa'], ['m1 bbbb']]] }], []],
  })
})
