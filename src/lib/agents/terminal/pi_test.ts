import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { forward } from '../inference/policy.ts'
import { createTerminalTools, delegateToTerminalAgent, terminalGuest, terminalMission } from './mod.ts'
import { incomplete, observedOutcome } from './outcome.ts'
import { piSession } from './pi.ts'

test('The terminal tool is absent outside a provisioned VM, including direct execution', async () => {
  if (terminalGuest()) return
  const error = await delegateToTerminalAgent(
    { objective: 'Summarize the samples.' },
    new AbortController().signal,
  ).catch((problem: Error) => problem.message)
  assert({
    given: 'an ordinary Sky installation',
    should: 'withhold terminal execution and reject a caller-specified executable or path',
    actual: [
      Object.keys(createTerminalTools()),
      error,
      terminalMission.safeParse({ objective: 'Review', cwd: '/' }).success,
    ],
    expected: [[], 'Terminal delegation requires a managed Sky agent VM.', false],
  })
})

const model = 'claude-opus-5-5'

const result = {
  outcome: 'completed' as const,
  report: 'The sample contains three records.',
  evidence: ['sample.txt'],
  checks: ['Read the count.'],
  changes: [],
  outstanding: [],
}

test('Terminal completion needs a structured, verified and observed result', () => {
  assert({
    given: 'prose, missing or failed observations, an unfinished result and a restriction',
    should: 'withhold success even if the model says completed',
    actual: [
      incomplete('Could not read the file.'),
      observedOutcome(result, false, false),
      observedOutcome(result, true, true),
      observedOutcome({ ...result, outstanding: ['Run the check.'] }, true, false),
      observedOutcome({ ...result, outcome: 'blocked' }, true, false),
    ].map((r) => r.outcome),
    expected: ['partial', 'partial', 'partial', 'partial', 'blocked'],
  })
})

function reply(useTool: boolean) {
  const usage = { input_tokens: 18, output_tokens: 7 }
  const events = [
    { type: 'message_start', message: { type: 'message', id: 'msg_1', role: 'assistant', content: [], model, usage } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: useTool
        ? { type: 'tool_use', name: 'bash', id: 'toolu_1', input: {} }
        : { type: 'tool_use', name: 'finish_mission', id: 'toolu_2', input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: useTool
        ? { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'cat sample.txt' }) }
        : { type: 'input_json_delta', partial_json: JSON.stringify(result) },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]
  return new Response(
    events.map((item) => 'event: ' + item.type + '\ndata: ' + JSON.stringify(item) + '\n\n').join(''),
    {
      headers: { 'content-type': 'text/event-stream' },
    },
  )
}

test('Pi runs its own terminal loop through the existing Sky inference policy', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sky-pi-test-'))
  try {
    await writeFile(join(cwd, 'sample.txt'), 'SYNTHETIC_RECORD_COUNT=3')
    const requests: string[] = []
    const progress: string[] = []
    const network = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const data = Buffer.from(await request.arrayBuffer()).toString('base64')
      return forward(
        {
          id: 1,
          url: request.url,
          data,
          type: request.headers.get('content-type') ?? '',
          beta: '',
        },
        request.signal,
        async () => true,
        (async (_url, options) => {
          requests.push(String(options?.body))
          return reply(requests.length === 1)
        }) as typeof fetch,
        async () => 'test-only',
      )
    }) as typeof fetch
    const report = await piSession(
      { provider: 'anthropic', model, network },
      cwd,
      {
        objective: 'Count the records.',
        context: 'See sample.txt',
        constraints: 'Read only.',
        expectedOutcome: 'Return the count.',
      },
      AbortSignal.timeout(10000),
      (line) => progress.push(line),
    )
    assert({
      given: 'a real Pi session with scripted provider responses and a disposable working directory',
      should: 'forward the brief and tool output, report progress and return only the final answer',
      actual: [
        requests.length,
        requests[0]?.includes('Read only.'),
        requests[0]?.includes('lastMigratedHead'),
        requests[1]?.includes('Count the records.'),
        requests[1]?.includes('cat sample.txt'),
        requests[1]?.includes('SYNTHETIC_RECORD_COUNT=3'),
        progress,
        report,
      ],
      expected: [2, true, true, true, true, true, ['Pi · 1 · bash'], result],
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('A failed or stopped Pi session never passes off an intermediate response as a deliverable', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sky-pi-test-'))
  try {
    const stop = new AbortController()
    const canceled = new Error('Owner stopped this turn')
    const interrupted = async (_url: string, options: RequestInit) => {
      const request = options.signal!
      stop.abort(canceled)
      if (request.aborted) throw request.reason
      return new Promise<Response>((_, reject) => {
        request.addEventListener('abort', () => reject(request.reason), { once: true })
      })
    }
    const refused = async () => Response.json({ error: { message: 'private diagnostic detail' } }, { status: 403 })
    const run = (network: typeof interrupted, signal: AbortSignal) =>
      piSession({ provider: 'anthropic', model, network }, cwd, { objective: 'Check the record count.' }, signal)
    const stopped = await run(interrupted, stop.signal).catch((error: unknown) => error)
    const failed = await run(refused, AbortSignal.timeout(5000)).catch((error: Error) => error.message)
    assert({
      given: 'cancellation during a model request and a provider refusal',
      should: 'honor the stop signal and report a connection issue without disclosing provider details',
      actual: [
        stopped === canceled,
        String(failed).includes('connection'),
        String(failed).includes('private diagnostic'),
      ],
      expected: [true, true, false],
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
