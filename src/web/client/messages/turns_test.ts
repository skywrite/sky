import { assert, test } from '#test'
import type { ConversationMessage } from '../../../service/handler/explorer/conversation.ts'
import { turnsOf } from './turns.ts'

const message = (time: string, author: string, date = '2026-03-10'): ConversationMessage => ({
  id: `m-${date}-${time}`,
  date,
  time,
  author,
  mine: author === 'Alex Morgan',
  html: '',
})

test({ name: 'message page - messages sent close together by one person are one turn' }, () => {
  const turns = turnsOf([
    message('16:42', 'Jane Doe'),
    message('16:43', 'Jane Doe'),
    message('16:51', 'Alex Morgan'),
    message('16:55', 'Jane Doe'),
    message('17:25', 'Jane Doe'),
    message('25:10', 'Jane Doe'),
    message('25:12', 'Jane Doe'),
    message('09:00', 'Jane Doe', '2026-03-11'),
  ])

  assert({
    given: 'two quick messages, a reply, a message after a long gap, a late night, and another date',
    should: 'start a turn for each new person, gap or date, and keep quick messages together',
    actual: turns.map((turn) => [turn.author, turn.mine, turn.messages.map((m) => m.time)]),
    expected: [
      ['Jane Doe', false, ['16:42', '16:43']],
      ['Alex Morgan', true, ['16:51']],
      ['Jane Doe', false, ['16:55']],
      ['Jane Doe', false, ['17:25']],
      ['Jane Doe', false, ['25:10', '25:12']],
      ['Jane Doe', false, ['09:00']],
    ],
  })
})
