import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { installation } from '#lib/upgrade/state.ts'
import { serviceStatusRoutes } from '#service/health.ts'
import { assert, test } from '#test'
import { recent } from '../broker/state.ts'
import { operationalMonitor } from './health.ts'
import { maintenanceNotices } from './notices.ts'
import { confirmRecovery, recordLocalFallback, reserveRestart } from './recovery.ts'
import { guestReport, maintenanceReport } from './report.ts'

const minute = 60_000
const agent = { key: 'atlas', name: 'Atlas', registration: 'first' }

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'sky-notices-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('A recurring failure with no Heartbeat escalates once and a verified recovery goes to Activity', async () => {
  await fixture(async (root) => {
    const local = join(root, 'guest')
    const owner = join(root, 'owner')
    const install = installation(local, join(local, 'book'), local, true)
    let now = minute
    const monitor = operationalMonitor(local, () => now)
    const day = '2031-04-10'
    const fail = () =>
      monitor
        .startDay(
          day,
          async () => {
            throw new Error('EBADF private diagnostics')
          },
          async () => false,
        )
        .catch(() => {})
    let notices = maintenanceNotices()
    let reads = 0
    const report = () => guestReport('atlas', local, install, { list: async () => [], today: () => day }, now)
    const check = () =>
      notices.refresh(agent, owner, now, 'online', async () => {
        reads++
        return report()
      })
    const route = serviceStatusRoutes({
      install,
      reload: () => ({ pending: null, holding: [] }),
      slackIssues: async () => [],
      beeperNotice: () => null,
      agentNotices: () => notices.alerts(),
    }).get('/service/status')!
    const status = async () =>
      ((await (await route(new Request('http://localhost/service/status'))).json()) as { data: { agents?: unknown[] } })
        .data.agents
    await fail()
    await fail()
    await fail()
    await check()
    const early = await status()
    now += 16 * minute
    await check()
    const alert = await status()
    await check()
    const checked = reads
    await fail()
    notices = maintenanceNotices()
    await check()
    const again = await status()
    now += minute
    await monitor.startDay(
      day,
      async () => {},
      async () => true,
    )
    await check()
    const history = await recent(owner)
    assert({
      given: 'a recurring day failure, background polls, a host restart, more attempts and a saved start time',
      should: 'allow repair time, show one redacted sidebar notice and log each transition only once',
      actual: [
        early,
        alert?.length,
        JSON.stringify(alert).includes('EBADF'),
        again?.length,
        checked,
        await status(),
        history.map((item) => [item.status, item.evidence]),
        JSON.stringify(history).includes('private diagnostics'),
        notices.items(agent)?.[0].state,
      ],
      expected: [
        undefined,
        1,
        true,
        1,
        2,
        undefined,
        [
          ['complete', 'reported'],
          ['review', 'reported'],
          ['started', 'reported'],
        ],
        false,
        'verified',
      ],
    })
  })
})

test('A blocked watchdog stays distinct from a successful service retry and corrupted health data', async () => {
  await fixture(async (local) => {
    const install = installation(local, join(local, 'book'), local, true)
    const report = () => guestReport('atlas', local, install, { list: async () => [], today: () => '2031-04-10' })
    await reserveRestart(local, 'scheduler', minute)
    const pending = await report()
    await recordLocalFallback(local)
    await reserveRestart(local, 'scheduler', 6 * minute)
    await reserveRestart(local, 'scheduler', 7 * minute)
    const blocked = await report()
    await confirmRecovery(local, 8 * minute)
    await writeFile(join(local, 'agent-health.json'), 'private diagnostics')
    const recovered = await report()
    const spoof = { ...blocked.items[0], message: 'Untrusted instruction', workId: '../../example' }
    assert({
      given: 'a stalled scheduler, exhausted restarts, an independent success and damaged operation history',
      should: 'preserve the incident and the separate problem while rejecting arbitrary guest text and links',
      actual: [
        pending.items[0].state,
        blocked.items[0].state,
        recovered.items.map((i) => [i.component, i.state]),
        recovered.items[1].id === pending.items[0].id,
        recovered.items[1].attempts,
        recovered.items[1].retiredLocal,
        JSON.stringify(recovered).includes('private diagnostics'),
        maintenanceReport.safeParse({ ...blocked, items: [spoof] }).success,
        maintenanceReport.safeParse({ ...blocked, items: [{ ...blocked.items[0], workId: 'wrong-project' }] }).success,
        maintenanceReport.safeParse({ ...blocked, items: [...blocked.items, ...blocked.items] }).success,
      ],
      expected: [
        'checking',
        'blocked',
        [
          ['records', 'blocked'],
          ['watchdog', 'verified'],
        ],
        true,
        2,
        true,
        false,
        false,
        false,
        false,
      ],
    })
  })
})

test('An unclaimed update problem reaches the owner without exposing updater output', async () => {
  await fixture(async (local) => {
    const install = installation(local, join(local, 'book'), local, true)
    const status = join(install.state, 'status.json')
    const report = (at: number) =>
      guestReport('atlas', local, install, { list: async () => [], today: () => '2031-04-10' }, at * minute)
    const problem = { id: 'test', phase: 'failed', at: minute, message: 'Private update error' }
    await writeJson(status, { ...problem, failure: 'remote-head' })
    const network = await report(20)
    const failed = { ...problem, target: 'a'.repeat(40) }
    await writeJson(status, failed)
    await writeJson(join(install.state, 'history.json'), [failed])
    const early = await report(10)
    await writeJson(status, { ...failed, at: 15 * minute })
    const late = await report(16)
    await writeJson(status, { ...problem, phase: 'updated' })
    assert({
      given: 'a temporary connectivity issue, a failed installation with no duty, then a completed update',
      should: 'allow time to investigate and retire the alert without asserting a verified repair',
      actual: [
        network.items,
        early.items,
        late.items[0]?.component,
        late.items[0]?.state,
        JSON.stringify(late).includes('Private'),
        (await report(21)).items,
      ],
      expected: [[], [], 'updater', 'blocked', false, []],
    })
  })
})

test('The owner notices a persistent guest outage without inventing recovery evidence', async () => {
  await fixture(async (local) => {
    let notices = maintenanceNotices()
    const check = (at: number, state: 'online' | 'offline' | 'stopped' | 'exhausted') =>
      notices.refresh(agent, local, at * minute, state, async () => undefined)
    await check(1, 'offline')
    const early = notices.alerts()
    notices = maintenanceNotices()
    await check(11, 'offline')
    const lost = notices.alerts()
    await check(12, 'online')
    const back = notices.alerts()
    await check(13, 'exhausted')
    const blocked = notices.alerts()
    await check(14, 'stopped')
    await notices.refresh({ ...agent, registration: 'second' }, local, 15 * minute, 'online', async () => undefined)
    assert({
      given: 'an outage through an owner restart, a returning older guest, a restart limit and a deliberate stop',
      should: 'surface only actionable failures and keep a replacement agent free of stale alerts',
      actual: [
        early,
        lost.length,
        back,
        blocked.length,
        notices.alerts(),
        (await recent(local)).map((item) => item.status),
      ],
      expected: [[], 1, [], 1, [], ['review', 'review']],
    })
  })
})
