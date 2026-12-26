import { reviewTools } from '#lib/involvement/discussion.ts'
import { assert, test } from '#test'
import { reviewProtocol } from './reviewMcp.ts'

test('The Codex review transport advertises only the four scoped tools and isolates errors and cancellation', async () => {
  const output: string[] = []
  const canceled: string[] = []
  const protocol = reviewProtocol(
    async (name, args, signal) => {
      if (name === 'wait_for_agent')
        return new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            canceled.push(name)
            resolve()
          })
        })
      if (name === 'read_proposal') return reviewTools.read_proposal.parse(args)
      throw new Error('Private failure detail')
    },
    (line) => output.push(line),
  )
  const send = (id: number | undefined, method: string, params: unknown = {}) =>
    protocol.receive(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  await send(1, 'initialize', { protocolVersion: '2025-06-18' })
  await send(undefined, 'notifications/initialized')
  await send(2, 'tools/list')
  await send(3, 'tools/call', { name: 'read_proposal', arguments: { offset: 20 } })
  await send(4, 'tools/call', { name: 'read_proposal', arguments: { agent: 'other' } })
  await send(5, 'tools/call', { name: 'decide' })
  await send(6, 'tools/call', { name: 'discuss_with_agent' })
  const waiting = send(7, 'tools/call', { name: 'wait_for_agent' })
  await send(undefined, 'notifications/cancelled', { requestId: 7 })
  await waiting
  const closing = send(8, 'tools/call', { name: 'wait_for_agent' })
  protocol.close()
  await closing
  const replies = output.map((line) => JSON.parse(line))
  assert({
    given: 'an attempted scope change, an owner-only action, a private exception, cancellation and a closed tab',
    should: 'answer valid calls, reject unrecognized input, omit private details and interrupt both waits',
    actual: [
      replies.map((r) => r.id),
      replies[0].result.capabilities,
      replies[1].result.tools.map((tool: { name: string }) => tool.name),
      JSON.parse(replies[2].result.content[0].text),
      replies[3].result.isError,
      replies[4].error.code,
      replies[5].result.isError,
      output.join('').includes('Private failure detail'),
      canceled,
    ],
    expected: [
      [1, 2, 3, 4, 5, 6],
      { tools: {} },
      ['read_proposal', 'discuss_with_agent', 'wait_for_agent', 'propose_final_fixes'],
      { offset: 20 },
      true,
      -32602,
      true,
      false,
      ['wait_for_agent', 'wait_for_agent'],
    ],
  })
})
