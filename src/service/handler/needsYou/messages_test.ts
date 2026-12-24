import { assert, test } from '#test'
import { messageId, messageRow } from './messages.ts'
import { NOW, reading, waiting } from './testHelpers.ts'

test('messageRow() links whoever asked', () => {
  const linkOf = (name: string) => (name === 'Jane Doe' ? '/people/jane-doe' : null)
  const requests = [
    waiting('lease', 'Jane Doe', 'Can you approve the lease?', { receivedAt: '2026-01-12T15:00:00Z' }),
    waiting('nudge', 'John Smith', 'Did you see this?', { receivedAt: '2026-01-13T15:00:00Z' }),
  ]
  const says = (line: string) => new Map(requests.map(({ item }) => [messageId(item.id), reading(line)]))
  const named = messageRow(requests, says('Jane Doe needs your approval of the lease'), { now: NOW, linkOf })
  const filled = messageRow(requests, says('{from} needs your approval of the lease'), { now: NOW, linkOf })
  assert({
    given: 'a reminder from someone else, with the first one named or left for Sky to fill in',
    should: 'say who asked, not who sent the reminder, and link the name either way',
    actual: [named.line, filled.line],
    expected: Array(2).fill({
      text: 'Jane Doe needs your approval of the lease.',
      names: [{ name: 'Jane Doe', href: '/people/jane-doe' }],
    }),
  })
})
