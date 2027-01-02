import { spyOn } from 'bun:test'
import { cpSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsManager } from '@earendil-works/pi-coding-agent'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import * as auth from '#shared/ai/keychainAuthFetch.ts'
import * as models from '#shared/ai/models.ts'
import * as shared from '#shared/ai/sharedInference.ts'
import * as config from '#shared/config/loader.ts'
import { assert, test } from '#test'
import { piCall as call } from '#test/pi.ts'
import { withAgentAutonomy } from '../autonomyPrompt.ts'
import * as broker from '../broker/client.ts'
import { forward } from '../inference/policy.ts'
import { failure, ModelRejection, rejected } from '../inference/rejection.ts'
import * as soul from '../soul.ts'
import { runCodex } from './codex.ts'
import * as install from './codexInstall.ts'
import * as jobs from './jobs.ts'
import { legacyPublicRead, openJob } from './jobs.ts'
import { createTerminalTools, delegateToTerminalAgent, terminalGuest, terminalMission } from './mod.ts'
import * as terminal from './mod.ts'
import { incomplete, observedOutcome } from './outcome.ts'
import { diagnoseRecovery, piSession, runPi, runPiReview, verifyChatClaim } from './pi.ts'
import * as browser from './publicPage.ts'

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

const reply = (useTool: boolean) =>
  useTool ? call('toolu_1', 'bash', { command: 'cat sample.txt' }) : call('toolu_2', 'finish_mission', result)

test('Pi uses the current Neon effort on a saved job and when taking over from Codex', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-neon-test-'))
  const agent = { name: 'Atlas', role: 'Research' }
  const job = 'b'.repeat(64) + '-0'
  const folder = await openJob(job, root)
  const saved = spyOn(jobs, 'openJob').mockResolvedValue(folder)
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({
    text: '{}',
    parsed: {
      agent,
      ai: {
        models: { strong: 'default-opus-5.6', fast: 'default-haiku-5.5', transcription: 'default-whisper' },
        profiles: {
          'default-gemini-4-neon': {
            provider: 'gemini',
            model: 'gemini-4-neon',
            options: { thinkingConfig: { thinkingLevel: 'low' } },
          },
        },
      },
    },
  })
  const sharing = spyOn(shared, 'sharingModels').mockReturnValue(true)
  const binary = spyOn(install, 'codexBinary').mockRejectedValue(new install.CodexInstallError('CLI unavailable.'))
  const notify = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Reported.' })
  const direct = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Called the provider directly.'))
  const principles = spyOn(soul, 'soulForTurn')
    .mockResolvedValueOnce('sample-preference-first')
    .mockImplementation(async (options) =>
      options?.scope === 'universal' ? 'shared principles only' : 'sample-preference-next',
    )
  const seen: { level: string; contents: string; system: string }[] = []
  const relay = spyOn(shared, 'modelTransport').mockReturnValue((async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init)
    const data = Buffer.from(await request.arrayBuffer()).toString('base64')
    return forward(
      { id: 1, url: request.url, type: request.headers.get('content-type') ?? '', beta: '', data },
      request.signal,
      async () => true,
      (async (_input: RequestInfo | URL, options?: RequestInit) => {
        const body = JSON.parse(String(options?.body))
        seen.push({
          level: body.generationConfig.thinkingConfig.thinkingLevel,
          contents: JSON.stringify(body.contents),
          system: JSON.stringify(body.systemInstruction),
        })
        const parts = [{ functionCall: { name: 'finish_mission', args: result }, thoughtSignature: 'sample' }]
        const chunk = {
          candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }],
          modelVersion: 'gemini-4-neon',
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 5, totalTokenCount: 105 },
        }
        return new Response('data: ' + JSON.stringify(chunk) + '\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as typeof fetch,
      async () => 'test-only',
    )
  }) as typeof fetch)
  try {
    const run = (objective: string) => runPi({ objective }, AbortSignal.timeout(10000), undefined, job)
    await run('Review the first sample.')
    settings.mockReturnValue({ text: '{}', parsed: { agent } })
    await run('Review the next sample.')
    assert({
      given: 'a saved low-effort session and a return to the agent default',
      should: 'send High through the host relay on the very next request and retain the previous conversation',
      actual: [
        seen.map((call) => call.level),
        seen[1]?.contents.includes('Review the first sample.'),
        direct.mock.calls.length,
      ],
      expected: [['LOW', 'HIGH'], true, 0],
    })
    const fresh = join(root, 'fresh')
    await mkdir(fresh)
    saved.mockResolvedValue(fresh)
    await runCodex(
      { objective: 'Inspect the sample.', constraints: 'Read only.' },
      AbortSignal.timeout(10000),
      undefined,
      'fresh',
      { soul: 'universal' },
    )
    assert({
      given: 'a resumed Pi job with changed preferences and a separate maintenance job falling back from Codex',
      should: 'refresh the system guidance, keep it out of history and preserve the maintenance restriction',
      actual: seen.map(({ system, contents }) => [
        system.includes('sample-preference-first'),
        system.includes('sample-preference-next'),
        system.includes('shared principles only'),
        contents.includes('sample-preference-'),
      ]),
      expected: [
        [true, false, false, false],
        [false, true, false, false],
        [false, false, true, false],
      ],
    })
    assert({
      given: 'an unavailable Codex installation on a new job',
      should: 'use the existing Pi preset and relay with only the new brief, preserving the scope',
      actual: [
        binary.mock.calls.length,
        seen[2]?.level,
        seen[2]?.contents.includes('You are Pi continuing'),
        seen[2]?.contents.includes('Read only.'),
        seen[2]?.contents.includes('Review the first sample.'),
        direct.mock.calls.length,
        notify.mock.calls.map(([input]) => input),
      ],
      expected: [
        1,
        'HIGH',
        true,
        true,
        false,
        0,
        [
          { op: 'harness.fallback', reason: 'cli', phase: 'started' },
          { op: 'harness.fallback', reason: 'cli', phase: 'partial' },
        ],
      ],
    })
  } finally {
    principles.mockRestore()
    notify.mockRestore()
    binary.mockRestore()
    relay.mockRestore()
    direct.mockRestore()
    sharing.mockRestore()
    settings.mockRestore()
    guest.mockRestore()
    saved.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('Pi continues a default Gemini response through the same host policy before executing its tool', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sky-pi-continue-'))
  const seen: Array<{ continuationToken?: string; generationConfig: { maxOutputTokens?: number } }> = []
  let reservations = 0
  const network = async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    const data = Buffer.from(await request.arrayBuffer()).toString('base64')
    return forward(
      { id: 1, url, data, type: request.headers.get('content-type') ?? '', beta: '' },
      request.signal,
      async () => {
        reservations++
        return true
      },
      (async (_input, options) => {
        seen.push(JSON.parse(String(options?.body)))
        const first = seen.length === 1
        const candidate = first
          ? { finishReason: 'MAX_TOKENS', continuationToken: 'resume-sample' }
          : {
              finishReason: 'STOP',
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'finish_mission', args: result }, thoughtSignature: 'sample' }],
              },
            }
        const chunk = {
          candidates: [candidate],
          usageMetadata: {
            promptTokenCount: 500,
            candidatesTokenCount: first ? 0 : 24,
            thoughtsTokenCount: first ? 65_536 : 0,
          },
        }
        return new Response('data: ' + JSON.stringify(chunk) + '\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as typeof fetch,
      async () => 'test-only',
    )
  }
  try {
    const run = (maxOutputTokens?: number) =>
      piSession(
        {
          provider: 'gemini',
          model: 'gemini-4-neon',
          thinkingLevel: 'high',
          network,
          contextWindow: 90_000,
          maxOutputTokens,
        },
        cwd,
        { objective: 'Report the sample count.' },
        AbortSignal.timeout(10000),
      )
    const report = await run()
    assert({
      given: 'a coding request that spends its default output on reasoning',
      should:
        'charge and check both requests, limit the continuation to the preset window and receive the completion once',
      actual: [
        reservations,
        seen.map((entry) => [entry.continuationToken, entry.generationConfig.maxOutputTokens]),
        report.report,
      ],
      expected: [
        2,
        [
          [undefined, 65_536],
          ['resume-sample', 89_500],
        ],
        result.report,
      ],
    })
    seen.length = 0
    reservations = 0
    const message = await run(65_536).then(
      () => '',
      (error: Error) => error.message,
    )
    assert({
      given: 'an explicit ceiling equal to the default that Pi supplies',
      should: 'stop at the configured limit without sending a continuation',
      actual: [reservations, seen.map((entry) => entry.generationConfig.maxOutputTokens), message.includes('cut off')],
      expected: [1, [65_536], true],
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('Pi streams OpenRouter function calls through the host policy', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sky-router-test-'))
  try {
    await writeFile(join(cwd, 'sample.txt'), 'SYNTHETIC_RECORD_COUNT=3')
    const model = 'deepseek/deepseek-v4.1-flash-1214'
    const seen: string[] = []
    const network = async (url: string, init: RequestInit) => {
      const req = new Request(url, init)
      const data = Buffer.from(await req.arrayBuffer()).toString('base64')
      return forward(
        { id: 1, url, type: req.headers.get('content-type') ?? '', beta: '', data },
        req.signal,
        async () => true,
        (async (_input: RequestInfo | URL, options?: RequestInit) => {
          seen.push(String(options?.body))
          const first = seen.length === 1
          const tool = {
            index: 0,
            id: 'call_' + seen.length,
            type: 'function',
            function: {
              name: first ? 'bash' : 'finish_mission',
              arguments: JSON.stringify(first ? { command: 'cat sample.txt' } : result),
            },
          }
          const chunk = (delta: object, finish_reason: string | null) =>
            'data: ' +
            JSON.stringify({
              id: 'sample',
              model,
              object: 'chat.completion.chunk',
              created: 0,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n'
          return new Response(
            chunk({ role: 'assistant', tool_calls: [tool] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          )
        }) as typeof fetch,
        async () => 'test-only',
      )
    }
    const report = await piSession(
      { provider: 'openrouter', model, network },
      cwd,
      { objective: 'Count the sample.' },
      AbortSignal.timeout(5000),
    )
    assert({
      given: 'an OpenRouter coding preset and a guest shell',
      should: 'complete with tool evidence across two signed requests',
      actual: [seen.length, seen[1]?.includes('SYNTHETIC_RECORD_COUNT=3'), report],
      expected: [2, true, result],
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('Pi runs its own terminal loop through the existing Sky inference policy', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sky-pi-test-'))
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({
    text: '{}',
    parsed: { agent: { name: 'Atlas', role: 'Writer' } },
  })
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
    const { system } = JSON.parse(requests[0]!) as { system: { text: string }[] }
    const guidance = await withAgentAutonomy('')
    assert({
      given: 'a real Pi session with scripted provider responses and a disposable working directory',
      should: 'forward the brief and tool output, report progress and return only the final answer',
      actual: [
        requests.length,
        requests[0]?.includes('Read only.'),
        system.some((part) => guidance.length > 0 && part.text.includes(guidance)),
        requests[0]?.includes('lastMigratedHead'),
        requests[1]?.includes('Count the records.'),
        requests[1]?.includes('cat sample.txt'),
        requests[1]?.includes('SYNTHETIC_RECORD_COUNT=3'),
        progress,
        report,
      ],
      expected: [2, true, true, true, true, true, true, ['Pi · 1 · bash', 'Pi · bash succeeded'], result],
    })
  } finally {
    settings.mockRestore()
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
    const problem = failure('external_reference', 'messages[0].content[1].source.url')
    const structured = await run(async () => rejected(problem), AbortSignal.timeout(5000)).catch(
      (error: unknown) => error,
    )
    assert({
      given: 'a host diagnostic on a refused Pi request',
      should: 'preserve the safe reason across the SDK boundary',
      actual: structured instanceof ModelRejection && structured.problem,
      expected: problem,
    })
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
    let isRetryable: boolean | undefined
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
    ).catch((error: Error & { isRetryable?: boolean }) => {
      isRetryable = error.isRetryable
      return error.message
    })
    return { requests, report, isRetryable }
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

/** As many tries as in use, without the seconds in between. */
function withoutWaiting() {
  const settings = SettingsManager.inMemory.bind(SettingsManager)
  return spyOn(SettingsManager, 'inMemory').mockImplementation((given) =>
    settings({ ...given, retry: { ...given?.retry, baseDelayMs: 1 } }),
  )
}
const unreachable = (): Response => {
  throw new TypeError('ECONNREFUSED: Was there a typo in the url or port?')
}
const brokenOff = () => {
  const usage = { input_tokens: 18, output_tokens: 1 }
  const message = { id: 'msg_1', type: 'message', role: 'assistant', content: [], model, usage }
  const start = 'event: message_start\ndata: ' + JSON.stringify({ type: 'message_start', message }) + '\n\n'
  const body = new ReadableStream({
    start(answer) {
      answer.enqueue(new TextEncoder().encode(start))
      setTimeout(() => answer.error(new TypeError('The socket connection was closed unexpectedly.')), 1)
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

test('Pi asks again after a lost connection, but not after a refusal', async () => {
  const quick = withoutWaiting()
  try {
    await cutOff(async ({ crashed, expired }, resume) => {
      const lost = [unreachable, brokenOff, unreachable, brokenOff, unreachable]
      const back = await resume(crashed, [() => reply(true), ...lost, () => reply(false)])
      const away = await resume(expired, [() => reply(true), ...lost, unreachable])
      const refused = await resume(expired, [refuse])
      const later = await resume(expired, [unreachable, () => reply(true), refuse])
      assert({
        given: 'five lost requests and then an answer, a connection that stays away, and a refused request',
        should: 'finish the first job without repeating its command, and say of the others whether waiting would help',
        actual: [
          [back.report, back.requests.length, back.requests.at(-1)!.split('cat sample.txt').length],
          [String(away.report).includes('connection'), away.requests.length, away.isRetryable],
          [String(refused.report).includes('connection'), refused.requests.length, refused.isRetryable],
          [String(later.report).includes('connection'), later.requests.length, later.isRetryable],
        ],
        expected: [
          [result, 7, 3],
          [true, 7, true],
          [true, 1, false],
          [true, 3, false],
        ],
      })
    })
  } finally {
    quick.mockRestore()
  }
})

test('Chat verification uses Pi with evidence reads alone and requires a real observation and citation', async () => {
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const settings = spyOn(config, 'readSkyConfigFile')
  const assign = (pin: boolean) =>
    settings.mockReturnValue({
      text: '{}',
      parsed: {
        ai: {
          models: { strong: 'default-opus-5.6', fast: 'default-haiku-5.5', transcription: 'default-whisper' },
          taskAssignments: pin ? { 'agent-chat-verification': { kind: 'preset', value: 'default-haiku-5.5' } } : {},
        },
      },
    })
  const sharing = spyOn(shared, 'sharingModels').mockReturnValue(true)
  const seen: { model: string; tools: string[] }[] = []
  let quote = 'Filed three samples'
  const relay = spyOn(shared, 'modelTransport').mockReturnValue((async (url: RequestInfo | URL, init?: RequestInit) => {
    const input = (await new Request(url, init).json()) as { model: string; tools: { name: string }[] }
    seen.push({
      model: input.model,
      tools: input.tools
        .map((t) => t.name)
        .filter((name) => name !== '__pi_deferred_placeholder__')
        .sort(),
    })
    return seen.length % 2
      ? call('toolu_1', 'inspect_state', { source: 'work' }, input.model)
      : call(
          'toolu_2',
          'report_finding',
          { conclusion: 'contradicted', explanation: 'The checkpoint shows progress.', observation: 1, quote },
          input.model,
        )
  }) as typeof fetch)
  const run = () =>
    verifyChatClaim(
      'Check the last report.',
      async (query) => ({ source: query.source, summary: 'Filed three samples.' }),
      AbortSignal.timeout(10000),
    )
  try {
    assign(true)
    const finding = await run()
    assign(false)
    quote = 'Filed twenty samples'
    const invented = await run().then(
      () => false,
      () => true,
    )
    guest.mockReturnValue(false)
    const outside = await run().then(
      () => false,
      () => true,
    )
    assert({
      given: 'a task pin, a reset with a fabricated citation and a call outside a guest',
      should: 'use the selected models, expose only bounded reads and reject unverifiable answers',
      actual: [
        finding.source,
        finding.quote,
        invented,
        outside,
        seen.length,
        seen[0]?.model,
        seen[2]?.model,
        seen[0]?.tools,
      ],
      expected: [
        'work',
        'Filed three samples',
        true,
        true,
        4,
        'claude-haiku-5-5',
        models.getProfile(models.roleProfile('reasoning')).model,
        ['inspect_state', 'report_finding'],
      ],
    })
  } finally {
    relay.mockRestore()
    sharing.mockRestore()
    settings.mockRestore()
    guest.mockRestore()
  }
})

test('Host recovery has its own Pi connection and only the diagnostic tools', async () => {
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(false)
  const settings = spyOn(config, 'readSkyConfigFile')
  const assign = (pin: boolean) =>
    settings.mockReturnValue({
      text: '{}',
      parsed: {
        ai: {
          models: { strong: 'default-opus-5.6', fast: 'default-haiku-5.5', transcription: 'default-whisper' },
          taskAssignments: pin ? { 'agent-recovery': { kind: 'preset', value: 'default-haiku-5.5' } } : {},
        },
      },
    })
  const relay = spyOn(shared, 'modelTransport').mockImplementation(() => {
    throw new Error('Guest relay unavailable.')
  })
  const seen: { model: string; tools: string[] }[] = []
  const key = spyOn(auth, 'keychainAuthFetch').mockReturnValue((async (url: RequestInfo | URL, init?: RequestInit) => {
    const input = (await new Request(url, init).json()) as { model: string; tools: { name: string }[] }
    seen.push({
      model: input.model,
      tools: input.tools
        .map((t) => t.name)
        .filter((n) => n !== '__pi_deferred_placeholder__')
        .sort(),
    })
    return seen.length === 1
      ? call('toolu_1', 'inspect_agent', {}, input.model)
      : call('toolu_2', 'choose_recovery', { action: 'checkpoints' }, input.model)
  }) as typeof fetch)
  const run = () =>
    diagnoseRecovery(
      'Inspect a failed turn.',
      async () => ({
        inferenceSocket: true,
        codexSocket: false,
        localService: false,
        shared: true,
        connected: true,
        limitReached: false,
        codex: false,
        codexConnected: false,
        interruptedMissions: 1,
      }),
      AbortSignal.timeout(10000),
    )
  try {
    assign(true)
    const action = await run()
    assign(false)
    const ignored = await run().catch(() => 'rejected')
    assert({
      given: 'a disconnected guest, a pinned model, then a reset and an answer with no inspection',
      should: 'use only the owner transport, enforce evidence and keep native tools unavailable',
      actual: [action, ignored, seen.length, seen[0]?.model, seen[2]?.model, seen[0]?.tools, relay.mock.calls.length],
      expected: [
        'checkpoints',
        'rejected',
        3,
        'claude-haiku-5-5',
        models.getProfile(models.roleProfile('reasoning')).model,
        ['choose_recovery', 'inspect_agent'],
        0,
      ],
    })
  } finally {
    key.mockRestore()
    relay.mockRestore()
    settings.mockRestore()
    guest.mockRestore()
  }
})

test('A proposing agent answers the reviewer with the selected model and the tools for this turn', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sky-review-pi-'))
  const settings = spyOn(config, 'readSkyConfigFile')
  const assign = (pin: boolean) =>
    settings.mockReturnValue({
      text: '{}',
      parsed: {
        ai: {
          models: { strong: 'default-opus-5.6', fast: 'default-haiku-5.5', transcription: 'default-whisper' },
          taskAssignments: pin ? { 'agent-code-review': { kind: 'preset', value: 'default-haiku-5.5' } } : {},
        },
      },
    })
  const sharing = spyOn(shared, 'sharingModels').mockReturnValue(true)
  const seen: { model: string; tools: string[]; body: string }[] = []
  const recorded = {
    message: 'The service waits for readiness.',
    checks: 'Read the startup code.',
    risks: 'Delayed startup.',
    files: [],
    blocked: false,
  }
  const corrected = { ...recorded, title: 'Wait for readiness', problem: 'The service started too soon.' }
  const network = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = await new Request(url, init).text()
    const input = JSON.parse(body)
    const tools = input.tools
      .map((tool: { name: string }) => tool.name)
      .filter((name: string) => name !== '__pi_deferred_placeholder__')
    seen.push({ model: input.model, tools: tools.sort(), body })
    return seen.length % 2
      ? call('toolu_1', 'read', { path: 'start.ts' }, input.model)
      : call('toolu_2', 'reply_to_reviewer', seen.length === 2 ? recorded : corrected, input.model)
  }) as typeof fetch
  const relay = spyOn(shared, 'modelTransport').mockReturnValue(network)
  try {
    await writeFile(join(cwd, 'start.ts'), 'await serviceReady()\n')
    assign(true)
    const answer = await runPiReview(cwd, 'Check readiness.', false, AbortSignal.timeout(10000))
    assign(false)
    const afterReset = await runPiReview(cwd, 'Check the test.', true, AbortSignal.timeout(10000))
    assert({
      given: 'a question with a pinned model, then a revision request after resetting the assignment',
      should: 'read the source before replying, reserve shell edits for revisions and keep unrelated tools out',
      actual: [
        answer,
        afterReset,
        seen.length,
        seen[0]?.model,
        seen[2]?.model,
        seen[0]?.tools,
        seen[2]?.tools,
        seen[1]?.body.includes('serviceReady()'),
        seen[0]?.body.includes('agent named in the proposer field. Sky is the project.'),
      ],
      expected: [
        recorded,
        corrected,
        4,
        'claude-haiku-5-5',
        models.getProfile(models.roleProfile('reasoning')).model,
        ['find', 'grep', 'ls', 'read', 'reply_to_reviewer'],
        ['bash', 'edit', 'find', 'grep', 'ls', 'read', 'reply_to_reviewer', 'write'],
        true,
        true,
      ],
    })
  } finally {
    relay.mockRestore()
    sharing.mockRestore()
    settings.mockRestore()
    await rm(cwd, { recursive: true, force: true })
  }
})

test('A job holds on to the shared connection while the owner’s Sky restarts', async () => {
  const preset = spyOn(models, 'getProfile').mockReturnValue({ provider: 'anthropic', model })
  let connected = true
  const sharing = spyOn(shared, 'sharingModels').mockImplementation(() => connected)
  const relay = spyOn(shared, 'modelTransport').mockReturnValue((async () => reply(false)) as unknown as typeof fetch)
  const keys = spyOn(KeychainSecretsProvider.prototype, 'list').mockRejectedValue(new Error('Looked for a key.'))
  const direct = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Called the provider directly.'))
  try {
    const job = runPi({ objective: 'Count the records.' }, AbortSignal.timeout(5000))
    connected = false
    const outcome = await job.then(
      (report) => report.outcome,
      (error: Error) => error.message,
    )
    assert({
      given: 'a connection that is there when the job starts and gone at its first request',
      should: 'use that connection and never go looking for a key',
      actual: [outcome, keys.mock.calls.length, direct.mock.calls.length],
      expected: ['partial', 0, 0],
    })
  } finally {
    direct.mockRestore()
    keys.mockRestore()
    relay.mockRestore()
    sharing.mockRestore()
    preset.mockRestore()
  }
})

test('An interrupted lookup on an old relay continues with inline history on a new host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-legacy-lookup-'))
  const job = 'a'.repeat(64) + '-0'
  const folder = await openJob(job, root)
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const signal = AbortSignal.timeout(10000)
  const read = browser.publicPageTool(signal)
  const lookup = spyOn(browser, 'publicPageTool').mockReturnValue({
    ...read,
    execute: async () => ({ content: [{ type: 'text', text: 'Desk listing' }], details: {} }),
  })
  try {
    const home = 'https://catalog.example.org/'
    const start = () => call('toolu_read', 'read_public_page', { url: home })
    const mission = { objective: 'Verify the desk listing.' }
    const submit = (network: (url: string, init: RequestInit) => Promise<Response>) =>
      piSession({ provider: 'anthropic', model, network }, root, mission, signal, undefined, undefined, folder)
    let requests = 0
    await submit(async () =>
      ++requests === 1
        ? start()
        : Response.json(
            {
              error: { message: 'This operation is outside the agent’s shared model access.' },
            },
            { status: 403 },
          ),
    ).catch(() => {})
    const recognized = await legacyPublicRead(job, root)
    const sent: string[] = []
    const result = await submit(async (url, init) => {
      const req = new Request(url, init)
      return forward(
        {
          id: 1,
          url,
          type: 'application/json',
          beta: '',
          data: Buffer.from(await req.arrayBuffer()).toString('base64'),
        },
        req.signal,
        async () => true,
        (async (_url, options) => {
          sent.push(String(options?.body))
          return sent.length === 1
            ? start()
            : call('toolu_finish', 'finish_mission', {
                outcome: 'completed',
                report: 'Checked the desk.',
                evidence: ['Desk listing'],
                checks: ['Read the page.'],
                changes: [],
                outstanding: [],
              })
        }) as typeof fetch,
        async () => 'mock',
      )
    })
    assert({
      given: 'an actual Pi journal with a successful guest read followed by the legacy 403',
      should: 'recognize that exact error, accept the saved browser input and stop recognizing it after success',
      actual: [recognized, sent[0]?.includes(home), result.outcome, await legacyPublicRead(job, root)],
      expected: [true, true, 'completed', false],
    })
  } finally {
    lookup.mockRestore()
    guest.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

test('Stopping a run does not count its unfinished calls as tool failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-stopped-run-'))
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const partial = { ...result, outcome: 'partial' as const }
  const reason = new Error('Stopped by the owner.')
  const attempt = async (stop: boolean) => {
    const controller = new AbortController()
    const failures: number[] = []
    let calls = 0
    const lookup = spyOn(browser, 'publicPageTool').mockReturnValue({
      ...browser.publicPageTool(controller.signal),
      execute: async () => {
        if (++calls === 4 && stop) controller.abort(reason)
        throw new Error('No page.')
      },
    })
    try {
      const outcome = await piSession(
        {
          provider: 'anthropic',
          model,
          network: async () =>
            calls < 4
              ? call('toolu_read_' + calls, 'read_public_page', { url: 'https://catalog.example.org/' })
              : call('toolu_finish', 'finish_mission', partial),
        },
        root,
        { objective: 'Check the desk.' },
        controller.signal,
        (_line, detail) => {
          if (detail) failures.push(detail.failures)
        },
      ).catch((error: unknown) => {
        // Only the stop itself may end the run. Any other error fails this test.
        if (!stop || error !== reason) throw error
        return 'stopped'
      })
      return { outcome, calls, failures }
    } finally {
      lookup.mockRestore()
    }
  }
  try {
    assert({
      given: 'four failed reads, with and without the run being stopped during the last one',
      should:
        'return the partial report or the exact stop reason, and count every failure except the one caused by stopping',
      actual: [await attempt(false), await attempt(true)],
      expected: [
        { outcome: partial, calls: 4, failures: [3, 4] },
        { outcome: 'stopped', calls: 4, failures: [3] },
      ],
    })
  } finally {
    guest.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
