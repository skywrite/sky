import type { JSONValue, ModelMessage } from 'ai'
import { assert, test } from '#test'
import { toolSenders } from './toolSenders.ts'

function result(toolName: string, value: JSONValue): ModelMessage {
  return {
    role: 'tool',
    content: [{ type: 'tool-result', toolName, toolCallId: toolName, output: { type: 'json', value } }],
  }
}

test('toolSenders uses only full names from structured screenshot dialogue and Slack authors', () => {
  const senders = toolSenders([
    result('read_image', {
      success: false,
      images: [{ success: true }, { success: false }],
      dialogue: [{ sender: ' Sam Rivera ', text: 'Ask Sam Carter.' }, { sender: null }, { sender: 'Sam' }],
    }),
    result('read_file', { success: true, kind: 'image', reading: { messages: [{ sender: 'Alex Kim' }] } }),
    result('slack_read_channel', {
      success: true,
      messages: [{ author: 'Sam Rivera', replies: [{ author: 'Jane Doe' }] }],
    }),
    result('slack_read_dm', { success: true, messages: [{ author: 'Jo Green', replies: null }] }),
    result('slack_read_thread', { success: true, messages: [{ author: 'Lee Reed' }, null] }),
    result('slack_read_thread', { success: false, messages: [{ author: 'Sam Carter' }] }),
    result('read_image', { success: false, dialogue: [{ sender: 'Sam Carter' }] }),
    result('search', { success: true, messages: [{ author: 'Sam Carter' }] }),
  ])
  assert({
    given: 'overlapping senders, a partial image batch, inline replies, failures and an unrelated search',
    should: 'keep each full sender once and ignore quoted people, bare names and failed reads',
    actual: senders,
    expected: ['Sam Rivera', 'Alex Kim', 'Jane Doe', 'Jo Green', 'Lee Reed'],
  })
})
