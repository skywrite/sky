import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { hostPhase, recoverOnHost, recoveryChoice, type DiagnoseRecovery } from './hostRepair.ts'
import { maintenanceNotices } from './notices.ts'
import { maintenanceReport, type Incident } from './report.ts'
import { rescueRequest } from './rescue.ts'

const failure: Incident = {
  id: 'a'.repeat(64),
  at: 1,
  attempts: 3,
  state: 'checking',
  component: 'heartbeat',
  repair: { phase: 'failed', at: 2 },
  signals: ['connection'],
}
const evidence = {
  version: 'b'.repeat(64),
  localService: false,
  inferenceSocket: false,
  codexSocket: false,
  shared: true,
  connected: false,
  codex: false,
  codexConnected: false,
  limitReached: false,
}
const minute = 60_000

test('Parent recovery respects limits, backs off across restarts and never substitutes a different repair', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-host-repair-'))
  const incident = { local, registration: 'test', item: failure }
  let now = minute
  let limitReached = true
  let attempts = 0
  let actions = 0
  const run = (diagnose: DiagnoseRecovery) =>
    recoverOnHost(
      incident,
      {
        inspect: async () => ({ ...evidence, limitReached }),
        apply: async () => {
          actions++
          return true
        },
      },
      diagnose,
      () => now,
    )
  const unavailable = async () => {
    attempts++
    throw new Error('Private connection details')
  }
  try {
    await run(unavailable)
    const held = await hostPhase(incident, now)
    limitReached = false
    now += minute
    await run(unavailable)
    await run(unavailable)
    const waiting = await hostPhase(incident, now)
    now += 60 * minute
    await run(async (_brief, inspect) => {
      await inspect()
      return 'official'
    })
    const blocked = await hostPhase(incident, now)
    const later = { ...incident, item: { ...failure, id: 'c'.repeat(64) } }
    now += minute
    await recoverOnHost(
      later,
      {
        inspect: async () => evidence,
        apply: async () => {
          actions++
          return true
        },
      },
      async (_brief, inspect) => {
        await inspect()
        return 'reconnect'
      },
      () => now,
    )
    await run(unavailable)
    assert({
      given: 'a shared request limit, an unavailable owner model and a suggested rollback of the official build',
      should: 'defer without repeated calls, reject unsafe action and allow a separate incident to recover',
      actual: [held, waiting, blocked, attempts, actions, await hostPhase(later, now), await hostPhase(incident, now)],
      expected: ['limit', 'unavailable', 'blocked', 1, 1, 'applied', 'blocked'],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})

test('Host recovery accepts only the bound incident and fixed tools', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-owner-notices-'))
  const record = { key: 'atlas', registration: 'sample' }
  const report = { agent: record.key, protocol: 1 as const, items: [failure] }
  const bad = { ...failure, repair: { ...failure.repair, instructions: 'Private guest text' } }
  const notices = maintenanceNotices()
  let calls = 0
  const command = async () => {
    calls++
    return JSON.stringify({ ...evidence, instructions: 'Private guest text' })
  }
  try {
    const invalid = await rescueRequest(command, 'fake', 'inspect').catch(() => 'rejected')
    const reply = await rescueRequest(command, failure.id, 'inspect').catch(() => 'rejected')
    const results: unknown[] = []
    let now = 0
    for (const phase of ['queued', 'investigating', 'unavailable', 'attention'] as const) {
      now += minute
      await notices.refresh(
        record,
        local,
        now,
        'online',
        async () => report,
        async () => phase,
      )
      results.push(notices.items(record)?.[0]?.state)
    }
    assert({
      given: 'invalid VM data, an attempted shell command and recurring failures of the parent check',
      should: 'reject arbitrary input and surface attention only when recovery cannot progress',
      actual: [
        invalid,
        reply,
        calls,
        recoveryChoice.safeParse({ action: 'shell' }).success,
        maintenanceReport.safeParse({ ...report, items: [bad] }).success,
        results,
      ],
      expected: ['rejected', 'rejected', 1, false, false, ['checking', 'checking', 'checking', 'blocked']],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
