import { spyOn } from 'bun:test'
import { reviewTools } from '#lib/involvement/discussion.ts'
import * as executables from '#lib/sys/executable.ts'
import { assert, test } from '#test'
import { checkReview, reviewProtocol } from './reviewMcp.ts'

test('Verification always runs the fixed project check under the read-only Codex sandbox', async () => {
  const invocations: string[][] = []
  const run = spyOn(executables, 'runExecutable').mockImplementation(async (program, args = []) => {
    invocations.push([program, ...args])
    return { success: false, code: 1, stdout: 'private detail', stderr: '$ tsc --noEmit\nprivate diagnostic' }
  })
  try {
    const issue = await checkReview('/tools/codex', '/example/checkout', AbortSignal.timeout(1000))
    assert({
      given: 'a failed type check containing private diagnostics',
      should: 'name the stage without exposing output or retrying outside the sandbox',
      actual: [invocations, issue],
      expected: [
        [
          [
            '/tools/codex',
            'sandbox',
            '-c',
            'sandbox_mode="read-only"',
            '--',
            process.execPath,
            '--no-env-file',
            '--cwd',
            '/example/checkout/src',
            'run',
            'dev:check',
          ],
        ],
        'Type checking failed. Inspect bun run dev:typecheck in src.',
      ],
    })
  } finally {
    run.mockRestore()
  }
})

test('Only the answer to the open terminal question can authorize an application', async () => {
  const output: string[] = []
  const choices: string[] = []
  const protocol = reviewProtocol(
    async (_tool, input, signal, confirm) => {
      reviewTools.request_approval.parse(input)
      const choice = await confirm('Apply the reviewed fix?', signal)
      choices.push(choice)
      return choice
    },
    (line) => output.push(line),
  )
  const send = (body: object) => protocol.receive(JSON.stringify({ jsonrpc: '2.0', ...body }))
  const ask = (id: number, input = {}) =>
    send({ id, method: 'tools/call', params: { name: 'request_approval', arguments: input } })
  const last = () => JSON.parse(output.at(-1)!)
  const accept = { action: 'accept', content: {} }
  await ask(1)
  const unavailable = last().result.isError
  await send({ id: 2, method: 'initialize', params: { capabilities: { elicitation: { form: {} } } } })
  await ask(3, { approved: true })
  const forged = last().result.isError
  const first = ask(4)
  const prompt = last()
  await send({ id: 'other', result: accept })
  await ask(5)
  const duplicate = last().result.isError
  await send({ id: prompt.id, result: { action: 'decline' } })
  await first
  const second = ask(6)
  const next = last()
  await send({ id: prompt.id, result: accept })
  await send({ id: next.id, result: accept, error: { code: -1, message: 'Disconnected' } })
  await second
  const third = ask(7)
  await send({ id: last().id, result: accept })
  await third
  const fourth = ask(8)
  const abandoned = last()
  await send({ method: 'notifications/cancelled', params: { requestId: 8 } })
  await send({ id: abandoned.id, result: accept })
  await fourth
  const final = ask(9)
  protocol.close()
  await final
  assert({
    given: 'a missing capability, forged tool input, duplicate prompt, old IDs, an error, cancellation and EOF',
    should: 'offer one native confirmation at a time and accept only the matching positive response',
    actual: [unavailable, forged, duplicate, prompt.method, prompt.params, prompt.id !== next.id, choices],
    expected: [
      true,
      true,
      true,
      'elicitation/create',
      { message: 'Apply the reviewed fix?', requestedSchema: { type: 'object', properties: {} } },
      true,
      ['decline', 'cancel', 'accept', 'cancel', 'cancel'],
    ],
  })
})

test('The Codex review transport advertises only the scoped tools and isolates errors and cancellation', async () => {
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
      ['read_proposal', 'discuss_with_agent', 'wait_for_agent', 'propose_final_fixes', 'request_approval'],
      { offset: 20 },
      true,
      -32602,
      true,
      false,
      ['wait_for_agent', 'wait_for_agent'],
    ],
  })
})
