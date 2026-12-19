import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { connectivity, intervalMs } from './connectivity.ts'
import { discover, pinned } from './discovery.ts'
import { advance, fixture, problem, source } from './fixtures.ts'
import { classifyRemoteFailure, gitText, RemoteHeadError } from './git.ts'
import { launchDelay, wakeGraceMs } from './launch.ts'
import { clock, schedulerTools, tick, type SchedulerTools } from './schedule.ts'
import { checkpoint, setPolicy } from './state.ts'
import { history, notice, report, status, updateProblem } from './status.ts'

const at = (time: string) => new ZonedDateTime({ date: '2030-01-02', time, timezone: 'UTC' })
const autonomous = { mode: 'autonomous', migrate: false } as const

test('Git diagnostics classify remote failures without copying private stderr', () => {
  const messages = [
    'Could not resolve host: example.com',
    'ssh: connect to host example.com port 22: Operation timed out',
    'The requested URL returned error: 503',
    'Failed to connect to example.com port 443',
    'Authentication failed for https://example.com/private-repository',
    'Permission denied (publickey).',
    "fatal: couldn't find remote ref refs/heads/main",
    'Host key verification failed.',
    'unknown response from example.com',
  ]
  const kinds = messages.map(classifyRemoteFailure)
  assert({
    given: 'Git errors, a missing remote ref and an unrecognized response',
    should: 'distinguish retryable transport errors from configuration errors and only publish safe details',
    actual: [kinds, kinds.some((kind) => new RemoteHeadError(kind, 'lookup').message.includes('example.com'))],
    expected: [['dns', 'timeout', 'server', 'network', 'access', 'access', 'branch', 'trust', 'unknown'], false],
  })
})

test('Transient checks use shared sub-minute deadlines without changing health or update history', async () => {
  await fixture(async ({ install, base }) => {
    await setPolicy(install, autonomous)
    let now = at('12:00').epochMilliseconds + 1234
    let calls = 0
    let online = true
    const poll = () =>
      tick(install, {
        ...schedulerTools,
        time: { ...clock, now: () => at('12:00'), nowMs: () => now },
        remote: async () => {
          calls++
          if (!online) throw new RemoteHeadError('dns', 'lookup')
          return base
        },
      })
    await poll()
    const success = now
    const first = await status(install)
    online = false
    now += intervalMs
    await poll()
    const delays: boolean[] = []
    for (const duration of [5000, 15_000, 30_000, 60_000]) {
      const deadline = (await connectivity(install))!.retryAt!
      const wait = deadline - now
      delays.push(duration === intervalMs ? wait === duration : Math.abs(wait - duration) <= duration / 10)
      now = deadline - 1
      await poll()
      now = deadline
      await Promise.all([poll(), poll()])
    }
    const outage = await status(install)
    const unhealthy = await updateProblem(install)
    online = true
    now = outage.connectivity!.retryAt!
    await poll()
    const after = await status(install)
    assert({
      given: 'a lost connection, a restarted watcher, a competing service and a recovery on the same commit',
      should: 'respect each retry deadline once and retain the last successful check through the outage',
      actual: [
        delays,
        calls,
        outage.connectivity?.consecutiveFailures,
        outage.connectivity?.lastSuccessAt,
        outage.notice,
        unhealthy,
        after.event?.id,
        (await history(install)).length,
        after.connectivity?.consecutiveFailures,
        after.connectivity?.retryAt,
        after.connectivity?.lastSuccessAt,
        after.connectivity?.lastFailure?.kind,
        await checkpoint(install),
      ],
      expected: [
        [true, true, true, true],
        7,
        5,
        success,
        null,
        null,
        first.event?.id,
        1,
        0,
        undefined,
        now,
        'dns',
        null,
      ],
    })
  })
})

test('A sleeping host cannot turn a brief outage into a persistent warning', async () => {
  await fixture(async ({ install, base }) => {
    await setPolicy(install, autonomous)
    let now = at('10:00').epochMilliseconds
    let online = true
    const poll = () =>
      tick(install, {
        ...schedulerTools,
        time: { ...clock, nowMs: () => now },
        remote: async () => {
          if (!online) throw new RemoteHeadError('timeout', 'lookup')
          return base
        },
      })
    await poll()
    online = false
    now += intervalMs
    await poll()
    const due = (await connectivity(install))!.retryAt!
    const firstDelay = launchDelay(now, now, due)
    now += 8 * 3_600_000
    const grace = wakeGraceMs(due, now)
    now += grace
    await poll()
    for (let i = 0; i < 14; i++) {
      now += intervalMs
      await poll()
    }
    const quiet = await status(install)
    now += intervalMs
    await problem(poll())
    const warning = await notice(install)
    const issue = await updateProblem(install)
    now += intervalMs
    online = true
    await poll()
    const recovered = await status(install)
    assert({
      given: 'a missed retry during sleep, 15 active minutes offline and a successful no-op poll',
      should: 'allow wake grace, count only active time, then clear the alert and health issue together',
      actual: [
        firstDelay >= 4500 && firstDelay <= 5500,
        grace,
        wakeGraceMs(now, now),
        quiet.connectivity?.activeMs,
        quiet.notice,
        warning?.failure,
        issue?.id,
        recovered.notice,
        await updateProblem(install),
        recovered.event?.phase,
        (await history(install)).map((entry) => entry.phase),
      ],
      expected: [
        true,
        10_000,
        0,
        14 * intervalMs,
        null,
        'remote-head',
        warning?.id,
        null,
        null,
        'current',
        ['current', 'failed', 'current'],
      ],
    })
  })
})

test('A failed fetch cannot authorize cached code or be rescued by a successful lookup alone', async () => {
  await fixture(async ({ install, origin, base }) => {
    await setPolicy(install, autonomous)
    let now = at('12:00').epochMilliseconds
    const time = { ...clock, nowMs: () => now }
    await tick(install, { ...schedulerTools, time })
    const lastSuccess = now
    const target = await advance(origin, source('labels'), 'Change the app', base)
    const comparison = await discover(install)
    const failed = { ...comparison, remoteFailure: 'server' as const }
    let ci = 0
    const tools: SchedulerTools = {
      ...schedulerTools,
      time,
      check: async () => failed,
      ci: async () => {
        ci++
        throw new Error('Unexpected CI call')
      },
    }
    now += intervalMs
    await tick(install, tools)
    now += intervalMs
    await tick(install, tools)
    const saved = await status(install)
    assert({
      given: 'a fresh remote SHA with a stale local comparison and two failed downloads',
      should: 'keep the installed revision, count both failures and refuse to pin or run CI',
      actual: [
        target === comparison.target,
        !!(await problem(Promise.resolve().then(() => pinned(failed)))),
        ci,
        saved.connectivity?.lastSuccessAt,
        saved.connectivity?.consecutiveFailures,
        saved.connectivity?.lastFailure?.operation,
        saved.notice,
        await gitText(install.code, 'rev-parse', 'HEAD'),
      ],
      expected: [true, true, 0, lastSuccess, 2, 'fetch', null, base],
    })
  })
})

test('Access failures are actionable immediately and cannot displace an unrelated problem', async () => {
  await fixture(async ({ install, base }) => {
    await setPolicy(install, autonomous)
    let now = at('12:00').epochMilliseconds
    const time = { ...clock, nowMs: () => now }
    const poll = (online: boolean) =>
      tick(install, {
        ...schedulerTools,
        time,
        remote: async () => {
          if (!online) throw new RemoteHeadError('access', 'lookup')
          return base
        },
      })
    await poll(true)
    now += intervalMs
    await problem(poll(false))
    const failed = await status(install)
    now += intervalMs
    await poll(true)
    const restored = await notice(install)
    await report(install, 'blocked', 'This build needs attention.', base)
    const blocked = await notice(install)
    now += intervalMs
    await poll(false)
    now += intervalMs
    await poll(true)
    assert({
      given: 'bad credentials, then a failed check while the build is blocked',
      should: 'alert on the first denial, recover automatically and keep the unrelated blocker visible',
      actual: [
        failed.notice?.phase,
        failed.connectivity?.lastFailure?.kind,
        failed.connectivity?.retryAt,
        restored,
        (await notice(install))?.id,
        (await updateProblem(install))?.phase,
      ],
      expected: ['failed', 'access', undefined, null, blocked?.id, 'blocked'],
    })
  })
})

test('A restored branch with a new commit clears the warning but still needs CI', async () => {
  await fixture(async ({ install, origin, base }) => {
    await setPolicy(install, autonomous)
    let now = at('11:00').epochMilliseconds
    const poll = () =>
      tick(install, {
        ...schedulerTools,
        time: { ...clock, nowMs: () => now },
        ci: async (_code, target, options) => ({
          status: 'pending',
          target,
          gate: options!.gate!,
          reason: 'Waiting for tests.',
        }),
      })
    await poll()
    await gitText(origin, 'branch', '-m', 'main', 'other')
    now += intervalMs
    await problem(poll())
    const missing = await status(install)
    const unavailable = await discover(install)
    await gitText(origin, 'branch', '-m', 'other', 'main')
    const target = await advance(origin, source('labels'), 'New build', base)
    now += intervalMs
    await poll()
    const waiting = await status(install)
    assert({
      given: 'a missing main branch, a cached ref, then a different build waiting for approval',
      should: 'identify the missing branch on lookup and fetch and keep the prior build while CI runs',
      actual: [
        missing.connectivity?.lastFailure?.kind,
        missing.notice?.phase,
        unavailable.remoteFailure,
        unavailable.target,
        waiting.buildHead,
        waiting.event?.target,
        waiting.event?.phase,
        waiting.notice,
        await updateProblem(install),
        (await history(install)).map((entry) => entry.phase),
      ],
      expected: [
        'branch',
        'failed',
        'branch',
        null,
        base,
        target,
        'deferred',
        null,
        null,
        ['deferred', 'checked', 'failed', 'current'],
      ],
    })
  })
})

test('Personal retries remain within one quiet night', async () => {
  await fixture(async ({ install }) => {
    await setPolicy(install, { mode: 'personal', migrate: false })
    let now = at('01:00')
    let idle = 4 * 3_600_000
    let attempts = 0
    const poll = () =>
      tick(install, {
        ...schedulerTools,
        time: { now: () => now, idle: async () => idle, started: async () => new PlainDate('2030-01-01') },
        check: async () => {
          attempts++
          throw new RemoteHeadError('network', 'fetch')
        },
      })
    await poll()
    now = at('01:01')
    await poll()
    idle = 0
    now = at('01:02')
    await poll()
    now = at('12:00')
    idle = 4 * 3_600_000
    await poll()
    assert({
      given: 'an interrupted overnight check followed by a returning owner and then daylight',
      should: 'retry only during the quiet window and leave the notebook untouched',
      actual: [attempts, await checkpoint(install), await notice(install)],
      expected: [2, null, null],
    })
  })
})
