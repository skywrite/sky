import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { sharedFetch } from '#shared/ai/sharedInference.ts'
import { assert, test } from '#test'
import { serveChannel } from '../inference/channel.ts'
import { forwardCodex } from '../inference/codex.ts'
import { codexModel, codexSession } from './codex.ts'
import { codexBinary } from './codexInstall.ts'
import { openJob, closeJob } from './jobs.ts'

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
  return new Response(
    events.map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  )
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
    const progress: string[] = []
    const network = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      seen.push(body.model + '/' + body.reasoning.effort)
      if (seen.length === 1)
        return stream({
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'printf atlas' }),
          call_id: 'call_1',
          id: 'fc_1',
        })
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
        given: 'one checked turn and a resumed turn with no tool observations',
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
      await closeJob('test', jobs)
    } finally {
      channel.stop()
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
