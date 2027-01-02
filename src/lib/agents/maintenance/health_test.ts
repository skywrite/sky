import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PassSummary } from '#lib/automations/runDue.ts'
import type { JobRecord } from '#lib/jobs/mod.ts'
import { CalendarStart } from '#lib/nbfs/calendarStart.ts'
import { installation } from '#lib/upgrade/state.ts'
import { serviceStatusRoutes } from '#service/health.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { needsHost, operationalIssues, operationalMonitor, operationStatus, recordRepair } from './health.ts'

async function fixture(check: (local: string) => Promise<void>) {
  const local = await mkdtemp(join(tmpdir(), 'sky-guest-health-'))
  try {
    await check(local)
  } finally {
    await rm(local, { recursive: true, force: true })
  }
}

test('Day startup retries survive a restart and only a saved stamp restores health', async () => {
  await fixture(async (local) => {
    const now = new ZonedDateTime('2031-03-08T23:30', 'America/New_York')
    let clock = 1000
    let stamp = false
    let attempts = 0
    const service = () => {
      const monitor = operationalMonitor(local, () => ++clock)
      return new CalendarStart(async (when) =>
        monitor.startDay(
          when.date,
          async () => {
            if (++attempts <= 3) throw Object.assign(new Error('Private detail'), { code: 'EBADF' })
          },
          async () => stamp,
        ),
      )
    }
    const issues = () => operationalIssues(local, now.date)
    const health = serviceStatusRoutes({
      install: installation(join(local, 'code'), join(local, 'book'), local, true),
      reload: () => ({ pending: null, holding: [] }),
      slackIssues: async () => [],
      beeperNotice: () => null,
      operationalIssues: issues,
    }).get('/health')!
    const probe = () => health(new Request('http://localhost/health'))
    let calendar = service()
    const tick = () => calendar.sample(now).catch((error: Error) => error.message)
    await tick()
    await tick()
    const transient = await probe()
    calendar = service()
    await tick()
    const failed = await probe()
    const [issue] = await issues()
    const onDisk = await readFile(join(local, 'agent-health.json'), 'utf8')
    const unconfirmed = await tick()
    const [still] = await issues()
    assert({
      given: 'two failed writes, a service restart, another error and a command that returned without a start stamp',
      should: 'show one redacted continuing failure for the right local date and retain the retry',
      actual: [
        transient.status,
        failed.status,
        await failed.json(),
        issue.component,
        issue.day,
        issue.code,
        issue.attempts,
        issue.firstAt,
        issue.at,
        onDisk.includes('Private detail'),
        still.id === issue.id,
        still.attempts,
        calendar.startedDay,
        unconfirmed,
        await operationalIssues(local, '2031-03-09'),
      ],
      expected: [
        200,
        503,
        { status: 'degraded', issues: [issue], restart: null },
        'day-start',
        now.date,
        'EBADF',
        3,
        1001,
        1003,
        false,
        true,
        4,
        undefined,
        'The day has no saved start time.',
        [],
      ],
    })
    stamp = true
    await tick()
    await tick()
    assert({
      given: 'the regular retry can save the start time again',
      should: 'clear the alert and stop retrying that day',
      actual: [attempts, calendar.startedDay, (await probe()).status, await issues()],
      expected: [5, now.date, 200, []],
    })
  })
})

function job(id: string, result?: Partial<PassSummary>): JobRecord<PassSummary> {
  return {
    id,
    owner: 1,
    input: {},
    status: result ? 'complete' : 'failed',
    result: result && {
      considered: 1,
      ran: [],
      stoodDown: [],
      notDue: [],
      charterErrors: [],
      unknownKeys: [],
      ...result,
    },
  }
}

test('The automation monitor counts independent failures of active jobs, not polls or idle minutes', async () => {
  await fixture(async (local) => {
    let time = 0
    const monitor = operationalMonitor(local, () => ++time)
    const name = 'Private example'
    const failure = {
      name,
      run: 'agent:heartbeat',
      outcome: 'failed' as const,
      lateMinutes: 0,
      message: 'Private error',
    }
    const run = (id: string) => monitor.automation(job(id, { ran: [failure] }))
    await run('a')
    await run('a')
    await monitor.automation(job('b', { notDue: [name] }))
    await run('c')
    const before = await operationalIssues(local)
    await run('d')
    await monitor.automation(job('e', { notDue: [name] }))
    const [active] = await operationalIssues(local)
    const status = async (id: string) => (await operationStatus(local, local, '2031-03-08', id)).state
    const pending = await status(active.id)
    const content = await readFile(join(local, 'agent-health.json'), 'utf8')
    await monitor.automation(job('f', { ran: [{ ...failure, outcome: 'nothing' }] }))
    const cleared = await operationalIssues(local)
    const recovered = await status(active.id)
    for (const id of ['g', 'h', 'i']) await run(id)
    const [again] = await operationalIssues(local)
    await monitor.automation(job('j', { stoodDown: [{ name, reason: 'paused' }] }))
    assert({
      given: 'a real successful attempt followed by a new failure streak and a pause',
      should: 'expire the earlier proof and never treat a pause as a successful retry',
      actual: [pending, recovered, await status(active.id), await status(again.id)],
      expected: ['failing', 'recovered', 'unknown', 'unknown'],
    })
    assert({
      given: 'a repeated result, a quiet minute, a recovery, a new streak and a pause',
      should: 'identify one incident per streak without retaining charter text, names or diagnostics',
      actual: [
        before,
        active.component,
        active.attempts,
        content.includes('Private'),
        cleared,
        active.id !== again.id,
        await operationalIssues(local),
      ],
      expected: [[], 'heartbeat', 3, false, [], true, []],
    })
  })
})

test('Recovery must match the failed operation and the persisted day result', async () => {
  await fixture(async (local) => {
    const monitor = operationalMonitor(local)
    const day = '2031-03-08'
    const failure = { name: 'atlas', run: 'sample:one', outcome: 'failed' as const, lateMinutes: 0 }
    for (const id of ['a', 'b', 'c']) {
      await monitor.automation(job(id, { ran: [failure] }))
      await monitor
        .startDay(
          day,
          async () => {},
          async () => false,
        )
        .catch(() => undefined)
    }
    const issues = await operationalIssues(local, day)
    const id = issues.find((issue) => issue.component === 'day-start')!.id
    const other = issues.find((issue) => issue.component === 'automation')!.id
    const rolledOver = await operationStatus(local, local, '2031-03-09', id)
    await monitor.automation(job('d', { ran: [{ ...failure, run: 'sample:two', outcome: 'acted' }] }))
    await monitor.startDay(
      day,
      async () => {},
      async () => true,
    )
    assert({
      given: 'a new day, another command with the same automation name and a missing day file after a reported success',
      should: 'require independent evidence for the original operation',
      actual: [
        rolledOver.state,
        (await operationStatus(local, local, day, other)).state,
        (await operationStatus(local, local, day, id)).state,
      ],
      expected: ['unknown', 'unknown', 'unknown'],
    })
  })
})

test('A successful worker result from before an outage cannot verify recovery', async () => {
  await fixture(async (local) => {
    const monitor = operationalMonitor(local)
    await monitor.automation(job('previous', {}))
    for (let i = 0; i < 3; i++) await monitor.automation(null, true)
    const [issue] = await operationalIssues(local)
    const check = async () => (await operationStatus(local, local, '2031-03-08', issue.id)).state
    await operationalMonitor(local).automation(job('previous', {}))
    const stale = await check()
    await monitor.automation(job('new', {}))
    assert({
      given: 'worker status becomes readable again',
      should: 'wait until a fresh pass succeeds',
      actual: [stale, await check()],
      expected: ['failing', 'recovered'],
    })
  })
})

test('Worker failures, unreadable schedules and individual automation failures resolve independently', async () => {
  await fixture(async (local) => {
    const monitor = operationalMonitor(local)
    const components = async () => (await operationalIssues(local)).map((issue) => issue.component).sort()
    for (const id of ['a', 'b', 'c'])
      await monitor.automation(
        job(id, {
          ran: [
            { name: 'old', run: 'workstreams:scan', outcome: 'failed', lateMinutes: 0 },
            { name: 'atlas', run: 'sample:one', outcome: 'failed', lateMinutes: 0 },
          ],
          stateError: 'Private error',
        }),
      )
    const first = await components()
    await monitor.automation(job('d'))
    await monitor.automation(job('d'))
    await monitor.automation(null, true)
    await monitor.automation(job('d'))
    const two = await components()
    await monitor.automation(job('e'))
    const all = await components()
    await monitor.automation(job('f', { notDue: ['atlas'] }))
    assert({
      given: 'a worker stops, cannot launch, stops again, and then finishes a quiet pass',
      should: 'report the worker once and retain only the active command failure after it recovers',
      actual: [first, two, all, await components()],
      expected: [
        ['automation', 'automation-config'],
        ['automation', 'automation-config'],
        ['automation', 'automation-config', 'automation-worker'],
        ['automation'],
      ],
    })
  })
})

test('An unreadable guest status degrades health without exposing the diagnostic or disrupting day startup', async () => {
  await fixture(async (local) => {
    await writeFile(join(local, 'agent-health.json'), 'Private invalid state')
    const health = serviceStatusRoutes({
      install: installation(join(local, 'code'), join(local, 'book'), local, true),
      reload: () => ({ pending: null, holding: [] }),
      slackIssues: async () => [],
      beeperNotice: () => null,
      operationalIssues: () => operationalIssues(local),
    }).get('/health')!
    await operationalMonitor(local).startDay(
      '2031-03-08',
      async () => {},
      async () => true,
    )
    const response = await health(new Request('http://localhost/health'))
    const body = await response.json()
    assert({
      given: 'a successful day start with corrupt local monitoring state',
      should: 'finish starting the day while reporting the unreadable state separately',
      actual: [response.status, body.status, body.issues[0].component, JSON.stringify(body).includes('Private')],
      expected: [503, 'degraded', 'agent-health', false],
    })
  })
})

test('A scheduled handoff defers health to the real Heartbeat worker', async () => {
  await fixture(async (local) => {
    const monitor = operationalMonitor(local)
    for (let i = 0; i < 3; i++) await monitor.heartbeat('atlas', true)
    const failed = await operationalIssues(local)
    await monitor.heartbeat('atlas', false)
    assert({
      given: 'repeated detached failures followed by a successful turn',
      should: 'record and clear the same Heartbeat incident',
      actual: [failed.map((item) => item.component), await operationalIssues(local)],
      expected: [['heartbeat'], []],
    })
  })
})

test('A dead worker and a dead repair are distinct from running or deferred work', async () => {
  await fixture(async (local) => {
    const name = 'sample'
    const file = join(local, 'agent-health.json')
    const monitor = operationalMonitor(local)
    for (let i = 0; i < 2; i++) await monitor.heartbeat(name, true)
    await monitor.beginHeartbeat(name)
    await monitor.heartbeat(name, 'deferred')
    await monitor.beginHeartbeat(name)
    const disk = JSON.parse(await readFile(file, 'utf8'))
    const stale = process.pid + ':earlier-boot-' + crypto.randomUUID()
    disk.inFlight.owner = stale
    await writeFile(file, JSON.stringify(disk))
    await operationalMonitor(local).heartbeat(name, 'deferred')
    await operationalMonitor(local).heartbeat(name, 'deferred')
    const [issue] = await operationalIssues(local)
    await recordRepair(local, issue!, { phase: 'investigating', at: 1 }, stale)
    const [lost] = await operationalIssues(local)
    await monitor.heartbeat(name, false)
    const late = await recordRepair(local, lost!, { phase: 'guided', help: 'runtime', at: 2 })
    assert({
      given: 'a reboot during a turn, repeated polls, a lost harness and a late owner reply after success',
      should: 'count the lost turn once, request help only for the interrupted repair and reject a stale response',
      actual: [
        issue?.attempts,
        issue?.signals,
        !!needsHost(issue?.repair),
        lost?.repair?.phase,
        needsHost(lost?.repair),
        late,
      ],
      expected: [3, ['operation', 'operation', 'worker'], false, 'interrupted', true, false],
    })
  })
})
