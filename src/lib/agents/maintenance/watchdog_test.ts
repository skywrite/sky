import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeGate, openGate, participate } from '#lib/upgrade/gate.ts'
import { installation } from '#lib/upgrade/state.ts'
import { RELOAD_EXIT_CODE } from '#service/reload.ts'
import { assert, test } from '#test'
import {
  confirmRecovery,
  readRecovery,
  recoveryIssues,
  recoveryMessage,
  requestedReboot,
  requestReboot,
  reserveRestart,
} from './recovery.ts'
import { supervise, watchProgress } from './watchdog.ts'

const minute = 60_000
async function fixture(run: (local: string) => Promise<void>) {
  const local = await mkdtemp(join(tmpdir(), 'sky-watchdog-'))
  try {
    await run(local)
  } finally {
    await rm(local, { recursive: true, force: true })
  }
}

test('The guest watchdog distinguishes scheduled progress from service liveness', () => {
  let now = 0
  const { message, observe } = watchProgress(() => now)
  message('idle')
  const boot = observe('alive')
  // A single detached assignment may run for hours.
  for (let i = 0; i < 180; i++) {
    now += minute
    message('idle')
    message('checked')
  }
  const working = observe('alive')
  now += 5 * minute
  message('held')
  const busy = observe('alive')
  message('idle')
  const stalled = observe('alive')
  const stillStalled = stalled.unchanged?.()
  message('completed')
  const verified = observe('alive')
  now += 10 * minute
  const paused = observe('upgrading')
  message('idle')
  const resumed = observe('alive')
  assert({
    given: 'a long-running job, a stuck scheduler during a chat, a successful pass and an upgrade',
    should: 'wait for other work, detect the stall even with HTTP up, and require new evidence after the update',
    actual: [
      boot.verified,
      working.reason,
      working.verified,
      busy.reason,
      stalled.reason,
      stillStalled,
      stalled.unchanged?.(),
      verified.verified,
      paused.reason,
      resumed.reason,
      resumed.verified,
    ],
    expected: [false, undefined, false, undefined, 'scheduler', true, false, true, undefined, undefined, false],
  })
})

test('A stuck startup and a frozen event loop both have a grace period', () => {
  let now = 0
  const { message, observe } = watchProgress(() => now)
  const probe = () => observe('missing').reason
  const startup = [probe(), probe(), probe(), probe()]
  now += 5 * minute
  startup.push(probe())
  message('idle')
  observe('alive')
  const network = [probe(), probe(), probe(), probe()]
  observe('alive')
  message('held')
  now += 2 * minute
  const stale = Array.from({ length: 4 }, () => observe('alive').reason)
  assert({
    given: 'a long boot, four consecutive missed HTTP probes and a frozen child behind an answering listener',
    should: 'distinguish boot from a dead service and disregard a stale busy signal',
    actual: [startup, network, stale],
    expected: [
      [undefined, undefined, undefined, undefined, 'startup'],
      [undefined, undefined, undefined, 'service'],
      [undefined, undefined, undefined, 'service'],
    ],
  })
})

test('A second incident during cooldown replaces the old success without spending a restart', async () => {
  await fixture(async (local) => {
    await reserveRestart(local, 'service', 0)
    await confirmRecovery(local, minute)
    const wait = await reserveRestart(local, 'scheduler', 2 * minute)
    const pending = await readRecovery(local)
    const [issue] = await recoveryIssues(local)
    await confirmRecovery(local, 3 * minute)
    assert({
      given: 'a fresh stall during cooldown and a subsequent successful pass',
      should: 'surface the new failure until recovery while preserving the remaining attempt',
      actual: [
        wait,
        pending.verifiedAt,
        pending.pending?.tries,
        pending.attempts,
        issue?.component,
        issue?.message.includes('waiting five minutes'),
        await recoveryIssues(local),
      ],
      expected: ['wait', undefined, 0, [0], 'watchdog', true, []],
    })
  })
})

test('The restart budget survives a new supervisor and a temporarily successful service', async () => {
  await fixture(async (local) => {
    const attempt = (at: number) => reserveRestart(local, 'crash', at * minute)
    const first = await Promise.all([attempt(0), attempt(0)])
    const early = await attempt(4)
    await confirmRecovery(local, 5 * minute)
    const second = await attempt(5)
    const third = await attempt(10)
    const muchLater = await attempt(200)
    const blocked = await readRecovery(local)
    await confirmRecovery(local, 201 * minute)
    const healthy = await readRecovery(local)
    assert({
      given: 'racing claims, a verified recovery and more crashes in the same hour',
      should: 'enforce the cooldown and stop until a working service verifies a fresh pass',
      actual: [
        first.sort(),
        early,
        second,
        third,
        muchLater,
        blocked.attempts,
        blocked.pending?.blocked,
        recoveryMessage(blocked)?.includes('service logs'),
        healthy.pending,
        healthy.verifiedAt,
        await attempt(202),
      ],
      expected: [
        ['restart', 'wait'],
        'wait',
        'restart',
        'blocked',
        'blocked',
        [0, 5 * minute],
        true,
        true,
        undefined,
        201 * minute,
        'restart',
      ],
    })
  })
})

test(
  'A frozen service is replaced and the next child has to prove recovery over IPC and HTTP',
  { timeout: 15_000 },
  async () => {
    await fixture(async (local) => {
      const install = installation(join(local, 'code'), join(local, 'book'), local, true)
      const entry = join(local, 'service.ts')
      const options = { local, install, entry, intervalMs: 20 }
      // There is no cooperating event loop and no HTTP listener in this generation.
      await writeFile(entry, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000)')
      let now = 0
      const restart = await supervise({ ...options, port: 0, elapsed: () => (now += 2 * minute) })
      const pending = await readRecovery(local)
      const server = createServer((_req, response) => {
        response.writeHead(503, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ status: 'degraded', issues: [{ component: 'day-start' }] }))
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      try {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('No health port')
        await writeFile(
          entry,
          [
            "import { readFileSync } from 'node:fs'",
            "const saved = () => JSON.parse(readFileSync(import.meta.dirname + '/agent-watchdog.json', 'utf8'))",
            "if (process.argv[2] !== '--guest-service') process.exit(1)",
            "process.send('idle')",
            "process.send('checked')",
            "setTimeout(() => { if (!saved().pending) process.exit(3); process.send('completed') }, 120)",
            'setInterval(() => { if (saved().verifiedAt) process.exit(3) }, 20)',
            'setTimeout(() => process.exit(3), 3000)',
          ].join('\n'),
        )
        const reload = await supervise({ ...options, port: address.port })
        const healthy = await readRecovery(local)
        assert({
          given: 'an unresponsive child followed by a working scheduler and an unrelated degraded operation',
          should: 'return through the launcher, verify the new worker, and leave the planned reload outside the budget',
          actual: [
            restart,
            pending.pending?.reason,
            reload,
            healthy.attempts.length,
            !!healthy.verifiedAt,
            healthy.pending,
          ],
          expected: [RELOAD_EXIT_CODE, 'startup', RELOAD_EXIT_CODE, 1, true, undefined],
        })
      } finally {
        server.close()
      }
    })
  },
)

test('An unexpected process exit requests a fresh launch even before the service can start', async () => {
  await fixture(async (local) => {
    const install = installation(join(local, 'code'), join(local, 'book'), local, true)
    const entry = join(local, 'service.ts')
    await writeFile(entry, 'process.exit(1)')
    const restart = await supervise({ install, entry, local, port: 0, intervalMs: 20 })
    const saved = await readRecovery(local)
    assert({
      given: 'a crashing service with neither Heartbeat nor Projects available',
      should: 'persist one attempt and ask the normal launcher to start Sky',
      actual: [restart, saved.pending?.reason, saved.pending?.tries],
      expected: [RELOAD_EXIT_CODE, 'crash', 1],
    })
  })
})

test('Only one idle VM boot may answer a watchdog reboot request', async () => {
  await fixture(async (local) => {
    const root = join(local, 'upgrade')
    const boot = '11111111-1111-4111-8111-111111111111'
    const next = '22222222-2222-4222-8222-222222222222'
    const request = (id = boot) => requestedReboot(local, root, id)
    await reserveRestart(local, 'startup', 0)
    await requestReboot(local, boot)
    const early = await request()
    await reserveRestart(local, 'crash', 5 * minute)
    await reserveRestart(local, 'crash', 10 * minute)
    await requestReboot(local, boot)
    const leave = await participate(root, 'worker')
    const working = await request()
    leave()
    const gate = await closeGate(root)
    const updating = await request()
    await openGate(root, gate)
    const idle = await request()
    await requestReboot(local, next)
    const repeated = await request(next)
    await confirmRecovery(local, 11 * minute)
    assert({
      given: 'a failed first restart, two exhausted attempts, a surviving worker, an update and a new boot',
      should: 'permit a single idle boot and clear the request on verification',
      actual: [early, working, updating, idle, repeated, await request()],
      expected: [undefined, undefined, undefined, boot, undefined, undefined],
    })
  })
})
