import { randomUUID } from 'node:crypto'
import { assert, test } from '#test'
import { AgentChat } from './assignments.ts'
import { readChatStream, type ChatProgress } from './chatStream.ts'

test('Chat checks each streamed frame and needs a matching final receipt', async () => {
  const agent = 'atlas'
  const requestId = randomUUID()
  const part = { agent, requestId, event: { type: 'text-delta', text: 'Early copy' } }
  const reset = { agent, requestId, event: { type: 'text-reset', text: '' } }
  const final = { agent, requestId, event: { type: 'text-delta', text: 'Revised ✓' } }
  const report = {
    protocol: 1,
    agent,
    items: [],
    turns: [{ requestId, at: '2025-03-15 10:00', text: 'Check', reply: 'Revised ✓' }],
  }
  const end = { agent, requestId, event: { type: 'done', report } }
  const observed: ChatProgress[] = []
  async function read(...frames: unknown[]) {
    const bytes = new TextEncoder().encode(frames.map((f) => JSON.stringify(f) + '\n').join(''))
    const response = new Response(
      new ReadableStream({
        start(c) {
          const split = bytes.indexOf(0xe2) + 1
          c.enqueue(bytes.slice(0, split))
          c.enqueue(bytes.slice(split))
          c.close()
        },
      }),
    )
    return readChatStream(
      response,
      agent,
      requestId,
      (e) => observed.push(e),
      (value) => AgentChat.parse(value),
    ).then(
      (r) => r.turns[0].reply,
      () => null,
    )
  }
  const foreign = await read({ ...part, agent: 'other' }, end)
  const wrong = await read({ ...part, requestId: randomUUID() }, end)
  const raw = await read({ ...part, event: { type: 'tool-call', input: 'private' } }, end)
  const leaked = observed.length
  const complete = await read(part, reset, final, end)
  const sequence = observed.map((e) => e.type)
  assert({
    given:
      'a foreign agent, a different message, a raw tool call, a retry across UTF-8 chunks and incomplete or duplicate receipts',
    should: 'render only the allowed updates and confirm the exact request once',
    actual: [
      foreign,
      wrong,
      raw,
      leaked,
      complete,
      sequence,
      await read(part),
      await read(end, end),
      await read({ ...end, event: { ...end.event, report: { ...report, turns: [] } } }),
    ],
    expected: [null, null, null, 0, 'Revised ✓', ['text-delta', 'text-reset', 'text-delta'], null, null, null],
  })
})
