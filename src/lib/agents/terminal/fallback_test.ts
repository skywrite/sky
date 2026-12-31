import { spyOn } from 'bun:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import * as broker from '../broker/client.ts'
import { diagnosticHeader } from '../inference/codexDiagnostic.ts'
import { failure, ModelRejection, rejected } from '../inference/rejection.ts'
import { codexRelayProblem, codexTurnProblem } from './codex.ts'
import { CodexUnavailable, withPiFallback } from './fallback.ts'
import { openJob } from './jobs.ts'
import { incomplete } from './outcome.ts'

test('Only a Codex availability failure can switch coding harnesses', () => {
  const turn = (codexErrorInfo: unknown) =>
    codexTurnProblem({ status: 'failed', error: { message: 'HTTP 429', codexErrorInfo } })
  const relay = (status: number) => codexRelayProblem(rejected(failure('provider', 'request', status)))
  assert({
    given: 'provider failures, failed native turns, a policy refusal and an interrupted turn',
    should: 'trust only the structured error, never the text of a refusal',
    actual: [
      relay(429),
      relay(401),
      relay(503),
      turn('usageLimitExceeded'),
      turn({ responseStreamDisconnected: { httpStatusCode: null } }),
      turn({ responseTooManyFailedAttempts: { httpStatusCode: 429 } }),
      turn({ responseTooManyFailedAttempts: { httpStatusCode: null } }),
      turn('sessionBudgetExceeded'),
      relay(403),
      turn('sandboxError'),
      turn({ httpConnectionFailed: { httpStatusCode: 403 } }),
      codexTurnProblem({ status: 'interrupted', error: { codexErrorInfo: 'rateLimitExceeded' } }),
    ].map((error) => (error instanceof CodexUnavailable ? error.reason : null)),
    expected: [
      'rate_limit',
      'sign_in',
      'provider',
      'rate_limit',
      'connection',
      'rate_limit',
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  })
})

test('A relay diagnostic explains the Pi handoff without controlling it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sky-diagnostic-'))
  const notify = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Reported.' })
  const issue = { kind: 'response', status: 200, format: 'html' }
  const problem = (value: string, rule: 'provider' | 'daily_requests' = 'provider') =>
    codexRelayProblem(rejected(failure(rule, 'request', 502), undefined, new Headers({ [diagnosticHeader]: value })))
  const progress: string[] = []
  const run = (error: unknown) =>
    withPiFallback(
      folder,
      AbortSignal.timeout(3000),
      (text) => progress.push(text),
      async () => {
        throw error
      },
      async () => incomplete('Verified.'),
    )
  try {
    await run(problem(JSON.stringify(issue)))
    await run(new Error('Must resume on Pi.'))
    const malicious = [
      '{',
      'x'.repeat(513),
      JSON.stringify({ ...issue, code: 'private-text' }),
      JSON.stringify({ ...issue, message: 'private-text' }),
    ]
    assert({
      given: 'a provider failure, a resumed job, a policy refusal and invalid diagnostic headers',
      should: 'keep the safe reason through resume and ignore untrusted codes or text',
      actual: [
        notify.mock.calls.map(([request]) => request),
        progress[0],
        problem(JSON.stringify(issue), 'daily_requests') instanceof ModelRejection,
        malicious.map((value) => problem(value)).every((e) => e instanceof CodexUnavailable && !e.relay),
      ],
      expected: [
        ['started', 'partial', 'started', 'partial'].map((phase) => ({
          op: 'harness.fallback',
          reason: 'provider',
          relay: issue,
          phase,
        })),
        'Codex returned HTTP 200 (HTML). Sky expected an event stream. Starting Pi for this step.',
        true,
        true,
      ],
    })
  } finally {
    notify.mockRestore()
    await rm(folder, { recursive: true, force: true })
  }
})

test('A stopped, blocked or disallowed job never triggers another execution', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sky-stop-test-'))
  const notify = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Reported.' })
  const controller = new AbortController()
  let attempts = 0
  const run = (codex: Parameters<typeof withPiFallback>[3]) =>
    withPiFallback(folder, controller.signal, undefined, codex, async () => {
      attempts++
      return incomplete('Unexpected Pi run.')
    })
  try {
    const quota = codexRelayProblem(rejected(failure('daily_requests', 'request', 429)))
    const disabled = codexRelayProblem(rejected(failure('disabled')))
    const spoof = new Error('HTTP 429')
    const results = await Promise.all(
      [quota, disabled, spoof].map((error) => run(() => Promise.reject(error)).catch((e) => e === error)),
    )
    const blocked = await run(async () => ({ ...incomplete('Awaiting approval.'), outcome: 'blocked' }))
    const paused = await run(async () => {
      controller.abort(new Error('Paused'))
      throw new CodexUnavailable('connection', 'Connection lost.')
    }).catch((error) => error.message)
    assert({
      given: 'a shared daily limit, a revoked grant, an ordinary error, a blocked report and a pause',
      should: 'return the original results without contacting Pi, the broker or recording a switch',
      actual: [
        quota instanceof ModelRejection,
        disabled instanceof ModelRejection,
        results,
        blocked.outcome,
        paused,
        attempts,
        notify.mock.calls.length,
        await readdir(folder),
      ],
      expected: [true, true, [true, true, true], 'blocked', 'Paused', 0, 0, []],
    })
  } finally {
    notify.mockRestore()
    await rm(folder, { recursive: true, force: true })
  }
})

test('If Pi cannot continue, the agent receives its actual error and Sky gets an outcome', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sky-failure-test-'))
  const notify = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Reported.' })
  const quota = new ModelRejection(failure('daily_requests', 'request', 429))
  try {
    const result = await withPiFallback(
      folder,
      AbortSignal.timeout(4000),
      undefined,
      async () => {
        throw new CodexUnavailable('provider', 'Offline.')
      },
      async () => {
        throw quota
      },
    ).catch((error) => error)
    assert({
      given: 'a provider outage and a daily limit on Pi',
      should: 'propagate the limit once without cycling between harnesses',
      actual: [result === quota, notify.mock.calls.map(([request]) => request)],
      expected: [
        true,
        [
          { op: 'harness.fallback', reason: 'provider', phase: 'started' },
          { op: 'harness.fallback', reason: 'provider', phase: 'failed' },
        ],
      ],
    })
  } finally {
    notify.mockRestore()
    await rm(folder, { recursive: true, force: true })
  }
})

test('An interrupted handoff resumes with Pi only for the unfinished job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-handoff-test-'))
  const notify = spyOn(broker, 'requestBroker').mockRejectedValue(new Error('Owner offline.'))
  const stopped = new AbortController()
  const calls: string[] = []
  const codex = async () => {
    calls.push('Codex')
    throw new CodexUnavailable('rate_limit', 'Private provider details.')
  }
  try {
    const folder = await openJob('sample', root)
    const paused = await withPiFallback(folder, stopped.signal, undefined, codex, async () => {
      calls.push('Pi')
      stopped.abort(new Error('Interrupted'))
      throw new Error('Interrupted')
    }).catch((error) => error.message)
    const signal = AbortSignal.timeout(4000)
    const resumed = await withPiFallback(
      await openJob('sample', root),
      signal,
      () => {
        throw new Error('Progress stream closed.')
      },
      codex,
      async () => {
        calls.push('Pi resumed')
        return incomplete('Checked the updated brief.')
      },
    )
    const next = async () => {
      calls.push('New Codex job')
      return incomplete('New brief.')
    }
    await withPiFallback(await openJob('next', root), signal, undefined, next, codex)
    const notice = { op: 'harness.fallback', reason: 'rate_limit' }
    assert({
      given: 'a restart with an unavailable parent and a closed progress stream',
      should: 'continue on Pi, keep Codex preferred and send only the cause and outcome codes',
      actual: [
        paused,
        resumed.report,
        calls,
        JSON.parse(await readFile(join(folder, 'fallback.json'), 'utf8')),
        notify.mock.calls.map(([request]) => request),
      ],
      expected: [
        'Interrupted',
        'Checked the updated brief.',
        ['Codex', 'Pi', 'Pi resumed', 'New Codex job'],
        'rate_limit',
        ['started', 'interrupted', 'started', 'partial'].map((phase) => ({ ...notice, phase })),
      ],
    })
  } finally {
    notify.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
