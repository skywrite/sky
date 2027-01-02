import { spyOn } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import * as shared from '#shared/ai/sharedInference.ts'
import { sharedFetch } from '#shared/ai/sharedInference.ts'
import { assert, test } from '#test'
import { piCall } from '#test/pi.ts'
import * as broker from '../broker/client.ts'
import { serveChannel } from '../inference/channel.ts'
import { forwardCodex } from '../inference/codex.ts'
import { failure, rejected } from '../inference/rejection.ts'
import * as guest from '../managedGuest.ts'
import * as soul from '../soul.ts'
import { codexModel, codexSession, runCodexMigration } from './codex.ts'
import * as installer from './codexInstall.ts'
import { codexBinary } from './codexInstall.ts'
import { CodexUnavailable, withPiFallback } from './fallback.ts'
import { openJob, closeJob } from './jobs.ts'
import { piSession } from './pi.ts'

const report = {
  outcome: 'completed',
  report: 'Checked',
  changes: [],
  checks: ['Verified the command output.'],
  evidence: ['The sample output was atlas.'],
  outstanding: [],
  rollback: null,
}
const final = {
  type: 'message',
  role: 'assistant',
  content: [{ type: 'output_text', text: JSON.stringify(report) }],
  id: 'msg_1',
  phase: 'final_answer',
}

function stream(item: object) {
  const events = [
    { type: 'response.created', response: { id: 'resp_1' } },
    { type: 'response.output_item.added', item },
    { type: 'response.output_item.done', item },
    { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item] } },
  ]
  // Bun.serve requires a native response even when the service tests have installed Hono's wrapper.
  return new Response(
    events.map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  ).clone()
}

// Opt in with an installed CLI. Both the workspace and CODEX_HOME are synthetic. No provider connection.
test(
  'Native Codex executes inside the workspace, streams through the separate relay and resumes only its job',
  { ignore: !process.env.SKY_TEST_CODEX_BINARY, timeout: 30_000 },
  async () => {
    const cwd = await mkdtemp('/tmp/sky-codex-test-')
    const signal = AbortSignal.timeout(25_000)
    await mkdir(join(cwd, '.sky'))
    const script = await readFile(new URL('../inference/guestRelay.ts', import.meta.url), 'utf8')
    const child = spawn(process.execPath, ['--no-env-file', '-e', 'const codexChannel=true;\n' + script], {
      env: { HOME: cwd },
    })
    const seen: string[] = []
    const guidance: string[][] = []
    const progress: string[] = []
    let challenge = false
    const network = (async (_url: string, init: RequestInit) => {
      if (challenge) return new Response('private page', { headers: { 'content-type': 'text/html' } })
      const body = JSON.parse(String(init.body))
      guidance.push(
        [body.instructions, JSON.stringify(body.input)].map((part) =>
          (part.match(/sample-preference-\w+/g) ?? []).join(),
        ),
      )
      seen.push(body.model + '/' + body.reasoning.effort)
      if (seen.length === 1) {
        const response = stream({
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'printf atlas' }),
          call_id: 'call_1',
          id: 'fc_1',
        })
        response.headers.delete('content-type')
        return response
      }
      if (seen.length === 2 && !JSON.stringify(body.input.at(-1)).includes('atlas'))
        throw new Error('Missing tool output.')
      if (seen.length === 2)
        return stream({ type: 'function_call', name: 'sample_tool', arguments: '{}', call_id: 'call_2', id: 'fc_2' })
      if (seen.length === 3 && !JSON.stringify(body.input.at(-1)).includes('verified'))
        throw new Error('Missing guest tool output.')
      return stream(final)
    }) as unknown as typeof fetch
    const channel = serveChannel(
      child,
      async () => true,
      () => {},
      (call, signal, reserve) =>
        forwardCodex(call, signal, reserve, network, async () => ({ token: 'synthetic', account: 'atlas' })),
    )
    const jobs = join(cwd, 'jobs')
    const principles = spyOn(soul, 'soulForTurn')
      .mockResolvedValueOnce('sample-preference-first')
      .mockResolvedValue('sample-preference-next')
    try {
      for (let i = 0; !channel.ready() && i < 100; i++) await delay(10)
      const run = async () =>
        codexSession({
          binary: process.env.SKY_TEST_CODEX_BINARY!,
          cwd,
          signal,
          folder: await openJob('test', jobs),
          mission: { objective: 'Check the sample output.' },
          tools: [
            {
              name: 'sample_tool',
              label: 'Sample',
              description: 'Return a sample',
              parameters: { type: 'object', properties: {} } as never,
              async execute() {
                return { content: [{ type: 'text', text: 'verified' }], details: {} }
              },
            },
          ],
          progress: (value) => progress.push(value),
          network: sharedFetch(join(cwd, '.sky/codex.sock')),
          model: codexModel({ provider: 'openai', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } }),
        })
      const first = await run()
      const saved = () => readFile(join(jobs, 'test/codex/thread.json'), 'utf8')
      const thread = await saved()
      const second = await run()
      assert({
        given: 'the notebook changes while the native job is idle',
        should: 'use current guidance on every model request without adding it to replayed messages',
        actual: guidance,
        expected: [...Array(3).fill(['sample-preference-first', '']), ['sample-preference-next', '']],
      })
      assert({
        given: 'a tool call streamed without Content-Type and a resumed turn with no tool observations',
        should: 'require fresh verification and preserve the native thread',
        actual: [
          first.outcome,
          second.outcome,
          thread === (await saved()),
          seen,
          progress.some((text) => text.includes('succeeded')),
        ],
        expected: ['completed', 'partial', true, Array(4).fill('gpt-6.3-astra/high'), true],
      })
      await writeFile(join(jobs, 'test/codex/thread.json'), JSON.stringify('11111111-1111-4111-8111-111111111111'))
      const restored = await run()
      assert({
        given: 'a thread ID without a saved Codex rollout',
        should: 'start a fresh thread and require new evidence',
        actual: [restored.outcome, (await saved()).includes('11111111-1111-4111-8111-111111111111')],
        expected: ['partial', false],
      })
      challenge = true
      const failed = await run().catch((error) => error)
      assert({
        given: 'a 200 HTML page from the provider on the same native relay',
        should: 'carry the original reply type across the guest socket without exposing page contents',
        actual: failed instanceof CodexUnavailable && [failed.reason, failed.relay],
        expected: ['provider', { kind: 'response', status: 200, format: 'html' }],
      })
      await closeJob('test', jobs)
    } finally {
      principles.mockRestore()
      channel.stop()
      await rm(cwd, { recursive: true, force: true })
    }
  },
)

test(
  'Native Codex migrations run an ephemeral review in scratch with no assignment tools or mission schema',
  { ignore: !process.env.SKY_TEST_CODEX_BINARY, timeout: 15000 },
  async () => {
    const cwd = await mkdtemp('/tmp/sky-codex-migration-')
    const resultPath = join(cwd, 'result.json')
    const prompt = 'Review this staged notebook and write result.json.'
    const managed = spyOn(guest, 'managedGuest').mockReturnValue(true)
    const binary = spyOn(installer, 'codexBinary').mockResolvedValue(process.env.SKY_TEST_CODEX_BINARY!)
    const calls: string[] = []
    const network = spyOn(shared, 'sharedFetch').mockReturnValue((async (_url, options) => {
      calls.push(String(options?.body))
      if (calls.length > 1) return stream(final)
      return stream({
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: `printf '%s' '{"complete":true}' > result.json` }),
        call_id: 'call_1',
        id: 'fc_1',
      })
    }) as typeof fetch)
    try {
      const review = () =>
        runCodexMigration(
          {
            cwd,
            resultPath,
            prompt,
            profile: { provider: 'openai', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } },
          },
          AbortSignal.timeout(10000),
        )
      await review()
      const body = JSON.parse(calls[0])
      assert({
        given: 'a migration using the native CLI and a synthetic model reply',
        should: 'use the subscription relay and write the report in the staged workspace',
        actual: [
          network.mock.calls[0][0].endsWith('/codex.sock'),
          calls.length,
          body.model,
          body.reasoning.effort,
          calls[0].includes(prompt),
          calls[0].includes('buy_item'),
          body.text?.format?.type === 'json_schema',
          JSON.parse(await readFile(resultPath, 'utf8')),
        ],
        expected: [true, 2, 'gpt-6.3-astra', 'high', true, false, false, { complete: true }],
      })
      network.mockReturnValue((async () => {
        throw new Error('Test relay closed')
      }) as unknown as typeof fetch)
      const failure = await review().catch((error: unknown) => error)
      assert({
        given: 'the subscription relay disappears after the connection check',
        should: 'return a typed availability failure so the updater can switch to Pi',
        actual: failure instanceof CodexUnavailable && failure.reason,
        expected: 'connection',
      })
    } finally {
      network.mockRestore()
      binary.mockRestore()
      managed.mockRestore()
      await rm(cwd, { recursive: true, force: true })
    }
  },
)

test(
  'Pi can verify the file left by a rate-limited native Codex turn without an assignment',
  { ignore: !process.env.SKY_TEST_CODEX_BINARY, timeout: 20000 },
  async () => {
    const cwd = await mkdtemp('/tmp/sky-handoff-')
    const folder = await openJob('sample', cwd)
    const signal = AbortSignal.timeout(15000)
    const mission = { objective: 'Write and verify sample.txt.', constraints: 'Write the file only once.' }
    const notify = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Reported.' })
    const prompts: string[] = []
    let calls = 0
    const network = (async () => {
      if (++calls > 1) return rejected(failure('provider', 'request', 429)).clone()
      return stream({
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'printf atlas-checkpoint >> sample.txt' }),
        call_id: 'call_1',
        id: 'fc_1',
      })
    }) as unknown as typeof fetch
    try {
      const result = await withPiFallback(
        folder,
        signal,
        undefined,
        () =>
          codexSession({
            cwd,
            folder,
            signal,
            binary: process.env.SKY_TEST_CODEX_BINARY!,
            network,
            tools: [],
            mission,
            model: codexModel({ provider: 'openai', model: 'gpt-6.3-astra' }),
          }),
        () =>
          piSession(
            {
              provider: 'anthropic',
              model: 'claude-opus-5-5',
              network: async (_url, options) => {
                prompts.push(new TextDecoder().decode(options.body as ArrayBuffer))
                return prompts.length === 1
                  ? piCall('toolu_1', 'read', { path: 'sample.txt' })
                  : piCall('toolu_2', 'finish_mission', { ...report, rollback: undefined })
              },
            },
            cwd,
            mission,
            signal,
            undefined,
            undefined,
            folder,
            { takeover: 'codex' },
          ),
      )
      const notice = { op: 'harness.fallback', reason: 'rate_limit' }
      assert({
        given: 'a provider 429 after a successful command in the guest workspace',
        should: 'hand off the original scope, verify the partial work and notify Sky at start and completion',
        actual: [
          calls,
          result.outcome,
          prompts[0]?.includes('You are Pi continuing'),
          prompts[0]?.includes(mission.constraints),
          prompts[1]?.includes('atlas-checkpoint'),
          await readFile(join(cwd, 'sample.txt'), 'utf8'),
          notify.mock.calls.map(([input]) => input),
        ],
        expected: [
          2,
          'completed',
          true,
          true,
          true,
          'atlas-checkpoint',
          [
            { ...notice, phase: 'started' },
            { ...notice, phase: 'completed' },
          ],
        ],
      })
    } finally {
      notify.mockRestore()
      await rm(cwd, { recursive: true, force: true })
    }
  },
)

test('The VM checks the Linux archive before extracting an executable', async () => {
  const root = await mkdtemp('/tmp/sky-download-')
  const commands: string[] = []
  try {
    const result = await codexBinary(AbortSignal.timeout(4000), undefined, {
      root,
      arch: 'x64',
      run: async (command, args = []) => {
        commands.push(command)
        await writeFile(args[args.indexOf('-o') + 1]!, 'invalid')
        return { success: true, code: 0, stdout: '', stderr: '' }
      },
    }).catch((error) => error.message)
    assert({
      given: 'a damaged archive',
      should: 'stop before invoking tar',
      actual: [commands, result.includes('failed verification')],
      expected: [['/usr/bin/curl'], true],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test(
  'Stopping a Codex mission cancels the model stream and leaves a resumable job',
  { ignore: !process.env.SKY_TEST_CODEX_BINARY, timeout: 10000 },
  async () => {
    const cwd = await mkdtemp('/tmp/sky-stop-')
    const canceled = new AbortController()
    const signal = AbortSignal.any([canceled.signal, AbortSignal.timeout(8000)])
    const folder = await openJob('work', cwd)
    let closed = false
    const network = (async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => {
            closed = true
            reject(new Error('canceled'))
          },
          { once: true },
        )
        canceled.abort(new Error('Paused'))
      })) as unknown as typeof fetch
    try {
      const result = await codexSession({
        cwd,
        folder,
        signal,
        binary: process.env.SKY_TEST_CODEX_BINARY!,
        network,
        tools: [],
        mission: { objective: 'Check the sample.' },
        model: codexModel({ provider: 'openai', model: 'gpt-6.3-astra' }),
      }).catch((error) => error.message)
      assert({
        given: 'a pause while the provider is streaming',
        should: 'stop the request without closing the job',
        actual: [result, closed, !!(await readFile(join(folder, 'codex/thread.json'), 'utf8'))],
        expected: ['Paused', true, true],
      })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  },
)

test(
  'A missing Codex login fails once without spending retries or using a provider key',
  { ignore: !process.env.SKY_TEST_CODEX_BINARY, timeout: 10000 },
  async () => {
    const cwd = await mkdtemp('/tmp/sky-login-')
    let calls = 0
    const network = (async () => {
      calls++
      // Materialize a native fetch response for Bun.serve even if an earlier Hono test wrapped Response.
      return new Response(null, { status: 401 }).clone()
    }) as unknown as typeof fetch
    try {
      const result = await codexSession({
        cwd,
        folder: await openJob('work', cwd),
        signal: AbortSignal.timeout(8000),
        binary: process.env.SKY_TEST_CODEX_BINARY!,
        network,
        tools: [],
        mission: { objective: 'Inspect the sample.' },
        model: codexModel({ provider: 'openai', model: 'gpt-6.3-astra' }),
      }).catch((error) => error.message)
      assert({
        given: 'the host could not obtain a subscription login',
        should: 'point to the connection action and stop the turn',
        actual: [calls, result.includes('Reconnect Codex')],
        expected: [1, true],
      })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  },
)
