import { cpSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { forward } from '../inference/policy.ts'
import { openJob } from './jobs.ts'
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

function call(id: string, name: string, input: unknown) {
  const usage = { input_tokens: 18, output_tokens: 7 }
  const events = [
    { type: 'message_start', message: { type: 'message', id: 'msg_1', role: 'assistant', content: [], model, usage } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', name, id, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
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

const reply = (useTool: boolean) =>
  useTool ? call('toolu_1', 'bash', { command: 'cat sample.txt' }) : call('toolu_2', 'finish_mission', result)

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

const count = 'SYNTHETIC_RECORD_COUNT=3'
const refuse = () => Response.json({ error: { message: 'Invalid history.' } }, { status: 400 })

/** A job stopped during its second command. `crashed` holds what was on disk at the moment that command started,
 * which is what a killed process leaves. `expired` holds what an orderly stop leaves. */
async function cutOff(
  check: (saved: { crashed: string; expired: string }, resume: typeof run) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'sky-pi-test-'))
  const cwd = join(root, 'home')
  const crashed = join(root, 'crashed')
  async function run(folder: string, turns: (() => Response)[], onStep?: (line: string) => void, stop?: AbortSignal) {
    const requests: string[] = []
    const network = async (_url: string, options: RequestInit) => {
      requests.push(Buffer.from(options.body as ArrayBuffer).toString())
      return turns[requests.length - 1]()
    }
    const signal = AbortSignal.any([AbortSignal.timeout(10000), ...(stop ? [stop] : [])])
    const connection = { provider: 'anthropic' as const, model, network }
    const report = await piSession(
      connection,
      cwd,
      { objective: 'Count the records.' },
      signal,
      onStep,
      undefined,
      folder,
    ).catch((error: Error) => error.message)
    return { requests, report }
  }
  try {
    await mkdir(cwd)
    await writeFile(join(cwd, 'sample.txt'), count)
    const expired = await openJob('atlas-0', join(root, 'jobs'))
    const stop = new AbortController()
    await run(
      expired,
      [() => reply(true), () => call('toolu_9', 'bash', { command: 'sleep 20' })],
      (line) => {
        if (!line.includes('· 2 ·')) return
        cpSync(expired, crashed, { recursive: true })
        stop.abort(new Error('Time expired.'))
      },
      stop.signal,
    )
    await check({ crashed, expired }, run)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('A job cut off by a crash or a timeout continues from its saved work', async () => {
  await cutOff(async ({ crashed, expired }, resume) => {
    for (const [state, folder, unfinished] of [
      ['a crash', crashed, 'No result provided'],
      ['a timeout', expired, 'aborted'],
    ]) {
      const { requests, report } = await resume(folder, [() => reply(true), () => reply(false)])
      const [first] = requests
      assert({
        given: state + ' during the second command, then another run of the same job',
        should:
          'send the earlier output, the unfinished command, the standing instructions and a warning to check first',
        actual: [
          first.includes(count),
          first.includes('sleep 20') && first.includes(unfinished),
          first.includes('lastMigratedHead'),
          first.includes('was cut off'),
          first.lastIndexOf('Count the records.') > first.indexOf('was cut off'),
          report,
        ],
        expected: [true, true, true, true, true, result],
      })
    }
  })
})

test('A continued job needs a new check before it can report completion', async () => {
  await cutOff(async ({ crashed }, resume) => {
    const { report } = await resume(crashed, [() => reply(false)])
    assert({
      given: 'a claim of completion that rests only on work from before the crash',
      should: 'keep it partial',
      actual: typeof report === 'string' ? report : report.outcome,
      expected: 'partial',
    })
  })
})

test('A damaged record never blocks the job', async () => {
  await cutOff(async ({ crashed, expired }, resume) => {
    const turns = [() => reply(true), () => reply(false)]
    const record = async (folder: string) => join(folder, (await readdir(folder))[0])
    await appendFile(await record(crashed), '{"type":"message","mess')
    await writeFile(await record(expired), '\0\0\0\0')
    const torn = await resume(crashed, turns)
    const lost = await resume(expired, turns)
    assert({
      given: 'a half-written last line, then an unreadable file',
      should: 'keep everything before the torn line, start over without the file, and still warn about partial changes',
      actual: [torn, lost].map(({ requests, report }) => [
        requests[0].includes(count),
        requests[0].includes('was cut off'),
        report,
      ]),
      expected: [
        [true, true, result],
        [false, true, result],
      ],
    })
  })
})

test('A record the provider keeps refusing is given up after three tries', async () => {
  await cutOff(async ({ crashed }, resume) => {
    const refused = async () => (await resume(crashed, [refuse])).requests[0].includes(count)
    const tries = [await refused(), await refused(), await refused()]
    const last = await resume(crashed, [() => reply(true), () => reply(false)])
    assert({
      given: 'three refused continuations, then another retry',
      should: 'stop sending the refused record and finish in a new conversation',
      actual: [tries, last.requests[0].includes(count), last.requests[0].includes('was cut off'), last.report],
      expected: [[true, true, true], false, true, result],
    })
  })
})
