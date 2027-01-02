import { join } from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { fixture, problem } from '#lib/upgrade/fixtures.ts'
import { nowMs, setPolicy, type Installation } from '#lib/upgrade/state.ts'
import type { UpdateEvent } from '#lib/upgrade/status.ts'
import { assert, test } from '#test'
import { dutyId, grant, maintain, readDuty, replyToDuty, setDuty, type MaintenanceHost } from './duty.ts'
import { guestReport } from './report.ts'
import { reviewUpdate } from './review.ts'
import { requestRetry } from './runtime.ts'

const target = 'a'.repeat(40)
const original = 'b'.repeat(40)
const failure: UpdateEvent = {
  phase: 'failed',
  gate: 'autonomous-ready',
  target,
  id: 'failed',
  at: 1,
  message: 'Missing a user tool.',
}
function scenario(install: Installation) {
  const actions: string[] = []
  const scopes: (string | undefined)[] = []
  const host: MaintenanceHost = {
    install,
    identity: { name: 'Atlas', role: 'Writer' },
    authorized: async () => true,
    evidence: async () => ({ event: failure, build: original }),
    eligible: async () => true,
    decide: async ({ inspect, delegate }) => {
      actions.push('inspect update')
      await inspect()
      await delegate({ mode: 'inspect', request: { objective: 'Find the missing prerequisite.' } })
      await delegate({ mode: 'repair', request: { objective: 'Restore the prerequisite.' } })
      return { action: 'retry', summary: 'Repaired prerequisite.' }
    },
    terminal: async (mission, _signal, _progress, _job, context) => {
      scopes.push(context?.soul)
      actions.push(mission.objective)
      return {
        outcome: 'completed',
        report: 'Verified.',
        checks: ['Checked.'],
        evidence: ['Tool version'],
        changes: [],
        outstanding: [],
      }
    },
    retry: async () => {
      actions.push('retry')
    },
    healthy: async () => false,
  }
  return { host, actions, scopes }
}

test('Only an authorized guest can initiate one repair and resume verification on a later Heartbeat', async () => {
  await fixture(async ({ install }) => {
    const { host, actions, scopes } = scenario(install)
    await maintain(host)
    await setDuty(install, true)
    await maintain({ ...host, authorized: async () => false })
    await maintain({ ...host, eligible: async () => false })
    for (const patch of [
      { phase: 'blocked' as const },
      { gate: 'personal-ready' as const },
      { failure: 'remote-head' as const },
      { target: 'invalid' },
    ])
      await maintain({ ...host, evidence: async () => ({ event: { ...failure, ...patch }, build: original }) })
    assert({
      given: 'no authority, no eligible target, a block, or an unrelated problem',
      should: 'avoid calling a model or terminal',
      actual: actions.length,
      expected: 0,
    })
    await maintain(host)
    await maintain(host)
    const first = await readDuty(install)
    host.evidence = async () => ({ event: null, build: target })
    await maintain(host)
    const second = await readDuty(install)
    host.healthy = async () => true
    await maintain(host)
    const last = await readDuty(install)
    assert({
      given: 'maintenance delegates inspection and repair',
      should: 'exclude notebook preferences from both coding sessions',
      actual: scopes,
      expected: ['universal', 'universal'],
    })
    assert({
      given: 'a clean terminal result, then a new build, then a healthy service',
      should: 'request a single retry and require the independent check after restart',
      actual: [actions, first?.phase, first?.missions.map((m) => m.mode), second?.phase, last?.phase],
      expected: [
        ['inspect update', 'Find the missing prerequisite.', 'Restore the prerequisite.', 'retry'],
        'waiting',
        ['inspect', 'repair'],
        'waiting',
        'verified',
      ],
    })
  })
})

test('Interrupted, unauthorized or failed maintenance cannot be replayed or counted as success', async () => {
  for (const mode of ['no diagnosis', 'revoked', 'unfinished', 'failed retry', 'interrupted'] as const)
    await fixture(async ({ install }) => {
      const { host, actions } = scenario(install)
      await setDuty(install, true)
      if (mode === 'no diagnosis')
        host.decide = async ({ delegate }) => {
          await delegate({ mode: 'repair', request: { objective: 'Skip diagnosis.' } })
          return { action: 'retry', summary: 'Done' }
        }
      const terminal = host.terminal
      host.terminal = async (mission, signal) => {
        const result = await terminal(mission, signal)
        if (mode === 'revoked') await setDuty(install, false)
        if (mode === 'unfinished') throw new Error('Lost report')
        return result
      }
      await maintain(host)
      if (mode === 'failed retry')
        host.evidence = async () => ({ event: { ...failure, at: nowMs() + 1 }, build: original })
      if (mode === 'interrupted') {
        const saved = await readDuty(install)
        await writeJson(join(install.state, 'agent-maintenance', 'latest.json'), { ...saved, phase: 'working' })
      }
      await maintain(host)
      await maintain(host)
      assert({
        given: mode,
        should: 'stop for the owner and never repeat a potentially completed action',
        actual: [
          (await readDuty(install))?.phase,
          actions.filter((a) => a === 'retry').length,
          actions.filter((a) => a === 'Skip diagnosis.').length,
        ],
        expected: ['owner', ['failed retry', 'interrupted'].includes(mode) ? 1 : 0, 0],
      })
    })
})

test('Retry only clears the backoff for the same authorized update', async () => {
  await fixture(async ({ install }) => {
    const file = join(install.state, 'pending.json')
    const hold = join(install.state, 'restored.json')
    const pending = {
      target,
      gate: 'autonomous-ready',
      range: { target, buildHead: original, lastMigratedHead: null },
      scope: 'app',
      retryAt: 20,
    }
    await setPolicy(install, { mode: 'autonomous', migrate: false })
    await writeJson(file, pending)
    const disabled = await problem(requestRetry(install, target, 'expired'))
    await setDuty(install, true)
    const access = (await grant(install))!
    const stale = await problem(requestRetry(install, original, access))
    await writeJson(hold, { target })
    const restored = await problem(requestRetry(install, target, access))
    await writeJson(hold, null)
    await setPolicy(install, { mode: 'autonomous', migrate: true })
    const migration = await problem(requestRetry(install, target, access))
    await setPolicy(install, { mode: 'autonomous', migrate: false })
    const before = await readJson(file)
    await setDuty(install, true)
    const expired = await problem(requestRetry(install, target, access))
    await requestRetry(install, target, (await grant(install))!)
    const retried = await readJson(file)
    const reviewed = { ...pending, scope: 'notebook', plan: 'c'.repeat(64) }
    await writeJson(file, reviewed)
    const leftover = await problem(requestRetry(install, target, (await grant(install))!))
    await setPolicy(install, { mode: 'autonomous', migrate: true })
    await requestRetry(install, target, (await grant(install))!)
    const { retryAt: _, ...kept } = reviewed
    assert({
      given: 'a failed update with a reviewed notebook plan, while notebook changes are off and then on',
      should: 'refuse it while they are off, then clear only the backoff and leave the plan to the updater',
      actual: [!!leftover, await readJson(file)],
      expected: [true, kept],
    })
    assert({
      given:
        'a disabled duty, another target, a rollback hold, an app update left from before notebook changes, or the eligible retry',
      should: 'preserve every other scheduling decision and never grant notebook authority',
      actual: [!!disabled, !!stale, !!restored, !!migration, !!expired, before, retried],
      expected: [
        true,
        true,
        true,
        true,
        true,
        pending,
        { target, gate: pending.gate, range: pending.range, scope: pending.scope },
      ],
    })
  })
})

test('A reply reopens one question without granting a repair or lifting an update hold', async () => {
  await fixture(async ({ install }) => {
    const { host, actions } = scenario(install)
    const question = 'Was the rollback intentional?'
    const answer = 'This was a recovery test.'
    await setDuty(install, true)
    await maintain({ ...host, decide: async () => ({ action: 'owner', summary: question }) })
    const wrong = await problem(replyToDuty(install, original, answer))
    await replyToDuty(install, target, answer)
    await setDuty(install, false)
    await setDuty(install, true)
    await maintain(host)
    await replyToDuty(install, target, answer)
    await maintain({ ...host, eligible: async () => false })
    let seen: unknown
    await maintain({
      ...host,
      decide: async ({ inspect }) => {
        seen = await inspect()
        return { action: 'owner', summary: 'Needs review.' }
      },
    })
    await maintain(host)
    assert({
      given: 'a different target, revoked permission, an ineligible build, then the approved target',
      should: 'provide the answer once to a fresh investigation and never assume a retry',
      actual: [!!wrong, (seen as { reply?: unknown })?.reply, actions, (await readDuty(install))?.summary],
      expected: [true, { question, answer }, [], 'Needs review.'],
    })
  })
})

test('An update decision stays private and applies once to the precise question and permission reviewed', async () => {
  await fixture(async ({ install }) => {
    const { host } = scenario(install)
    await setDuty(install, true)
    await maintain({
      ...host,
      decide: async (options) => {
        await host.decide(options)
        return { action: 'owner', summary: 'Review the prerequisite change.' }
      },
      terminal: async (request, signal) => ({
        ...(await host.terminal(request, signal)),
        changes: ['Replaced the private helper.'],
        rollback: 'Restore the saved helper.',
      }),
    })
    const saved = (await readDuty(install))!
    const id = dutyId(saved)
    const read = () => reviewUpdate(install, 'atlas', id)
    const snapshot = () =>
      guestReport('atlas', install.home, install, { list: async () => [], today: () => '2031-04-10' })
    const automatic = await snapshot()
    const initial = (await read())!
    const reply = (revision: string) =>
      reviewUpdate(install, 'atlas', id, { target, revision, answer: 'Check the installed version.' })
    await setDuty(install, false)
    await setDuty(install, true)
    const stale = await reply(initial.revision!)
    const current = (await read())!
    const accepted = await reply(current.revision!)
    const repeated = await reply(current.revision!)
    const stalled = await guestReport(
      'atlas',
      install.home,
      install,
      { list: async () => [], today: () => '2031-04-10' },
      nowMs() + 60 * 60_000,
    )
    assert({
      given: 'a question, a revoked and restored permission, then the same submitted answer twice',
      should: 'disclose only on demand, reject the stale version, and keep the answer private',
      actual: [
        automatic.items[0]?.state,
        JSON.stringify(automatic).includes('helper'),
        initial.evidence.includes('Restore the saved helper.'),
        initial.evidence.includes('Tool version'),
        JSON.stringify(initial).includes((await grant(install))!),
        stale,
        accepted?.answered,
        repeated,
        (await snapshot()).items[0]?.state,
        stalled.items[0]?.state,
        JSON.stringify(await read()).includes('Check the installed version.'),
      ],
      expected: ['decision', false, true, true, false, undefined, true, undefined, 'checking', 'blocked', false],
    })
  })
})

test('An independent update closes its owner question even when a browser is still open', async () => {
  await fixture(async ({ install }) => {
    const { host } = scenario(install)
    await setDuty(install, true)
    await maintain({ ...host, decide: async () => ({ action: 'owner', summary: 'Review this update.' }) })
    const saved = (await readDuty(install))!
    const id = dutyId(saved)
    const review = (await reviewUpdate(install, 'atlas', id))!
    const file = join(install.state, 'history.json')
    const event = { ...failure, at: saved.started + 1 }
    await writeJson(file, [{ ...event, phase: 'checked' }])
    const checked = await reviewUpdate(install, 'atlas', id)
    await writeJson(file, [{ ...event, phase: 'updated' }])
    const input = { target, revision: review.revision!, answer: 'Try again.' }
    const stale = await reviewUpdate(install, 'atlas', id, input)
    const late = await problem(replyToDuty(install, target, input.answer, input.revision))
    const report = await guestReport('atlas', install.home, install, {
      list: async () => [],
      today: () => '2031-04-10',
    })
    assert({
      given: 'a later update check and a real completed update after the question appeared',
      should: 'retire only after installation, reject the pending reply and retain the original evidence',
      actual: [checked?.revision === review.revision, stale, !!late, report.items, await readDuty(install)],
      expected: [true, undefined, true, [], saved],
    })
  })
})

test('An owner reply can resume a recent investigation but never a write or an unverified diagnosis', async () => {
  for (const mode of ['observed', 'expired', 'partial', 'wrote'] as const)
    await fixture(async ({ install }) => {
      const { host, actions } = scenario(install)
      await setDuty(install, true)
      const terminal = host.terminal
      await maintain({
        ...host,
        terminal: async (request, signal) => {
          const result = await terminal(request, signal)
          return mode === 'partial' ? { ...result, checks: [] } : result
        },
        decide: async ({ inspect, delegate }) => {
          await inspect()
          await delegate({ mode: 'inspect', request: { objective: 'Investigate.' } })
          if (mode === 'wrote') await delegate({ mode: 'repair', request: { objective: 'Apply.' } })
          return { action: 'owner', summary: 'Check the release.' }
        },
      })
      if (mode === 'expired') {
        const saved = await readDuty(install)
        await writeJson(join(install.state, 'agent-maintenance', 'latest.json'), { ...saved, finished: 1 })
      }
      await replyToDuty(install, target, 'This release is authorized.')
      await maintain({
        ...host,
        decide: async ({ inspect, diagnosis, delegate }) => {
          await inspect()
          if (!diagnosis) return { action: 'owner', summary: 'Fresh investigation required.' }
          await delegate({ mode: 'repair', request: { objective: 'Apply.' } })
          return { action: 'retry', summary: 'Verified the fix.' }
        },
      })
      assert({
        given: mode,
        should: 'reuse only completed read-only evidence and never replay changes',
        actual: [actions, (await readDuty(install))?.phase],
        expected:
          mode === 'observed'
            ? [['Investigate.', 'Apply.', 'retry'], 'waiting']
            : [mode === 'wrote' ? ['Investigate.', 'Apply.'] : ['Investigate.'], 'owner'],
      })
    })
})
