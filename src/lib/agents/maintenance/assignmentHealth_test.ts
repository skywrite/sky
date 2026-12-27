import { spyOn } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hash } from '#lib/outbox/files.ts'
import { continueLimit, lastOwnerAction } from '#lib/workstreams/assignment.ts'
import { MISSING_ANTHROPIC_KEY } from '#shared/ai/llm/anthropicProvider.ts'
import * as shared from '#shared/ai/sharedInference.ts'
import { assert, test } from '#test'
import { now, withAssignment } from '../../../test/assignmentTrial.ts'
import { failure } from '../inference/rejection.ts'
import { checkAssignments } from './assignmentHealth.ts'
import { operationalHistory, operationalMonitor, operationStatus } from './health.ts'

test('Repeated checkpoints, independent tool errors and a verified recovery are distinct observations', async () => {
  await withAssignment('Complete the sample.', async (store, id) => {
    const work = (await store.get(id))!
    const grant = await store.getGrant(id)
    let time = 0
    const tick = async () => {
      const monitor = operationalMonitor(store.stateDir, () => ++time)
      await checkAssignments(store, [work], monitor, now, async () => true)
      return operationalHistory(store.stateDir)
    }
    const attempt = async (sequence: number, label: string, failures = 0) => {
      await store.putRun({
        id: 'attempt-' + sequence,
        workstreamId: id,
        trigger: 'scheduled',
        status: 'completed',
        summary: label,
        started: now,
        finished: now,
        sequence,
        ownerAction: lastOwnerAction(work),
        grantRevision: grant.revision,
        progressDigest: hash(label),
        artifactIds: [],
        ...(failures && { toolFailures: { read_public_page: failures } }),
      })
      return tick()
    }
    const repeated = 'Private sample remains unchanged.'
    await attempt(1, repeated)
    const quiet = await attempt(2, repeated)
    const stuck = await attempt(3, repeated)
    const still = await tick()
    const progress = await attempt(4, 'Reached the next milestone.')
    const tool = await attempt(5, 'Research continuing.', 3)
    const unrelated = await attempt(6, 'A different item progressed.')
    const raw = await readFile(join(store.stateDir, 'agent-health.json'), 'utf8')
    assert({
      given: 'real run IDs, a repeated poll and three failures of the same tool',
      should: 'detect a stall only once, verify subsequent progress and keep the new tool incident separate',
      actual: [
        quiet.active.length,
        stuck.active[0]?.attempts,
        still.active[0]?.id === stuck.active[0]?.id,
        still.active[0]?.attempts,
        progress.resolved[0]?.id === stuck.active[0]?.id,
        tool.active[0]?.attempts,
        tool.active[0]?.id !== stuck.active[0]?.id,
        unrelated.resolved.some((item) => item.id === tool.active[0]?.id),
        raw.includes(repeated),
        raw.includes(id),
      ],
      expected: [0, 3, true, 3, true, 3, true, false, false, false],
    })
  })
})

test('Only a health investigation uses the fixed interruption limit', async () => {
  await withAssignment('Check the sample.', async (store, id) => {
    const work = (await store.get(id))!
    const runs = [1, 2, 3, 4, 5].map((sequence) => ({
      id: 'attempt-' + sequence,
      workstreamId: id,
      trigger: 'scheduled' as const,
      status: 'interrupted' as const,
      started: now,
      finished: now,
      sequence,
      summary: 'Stopped.',
      artifactIds: [],
      ownerAction: lastOwnerAction(work),
    }))
    const held = runs.slice(0, 4)
    const ordinary = continueLimit(work, held)
    work.creationOperationId = 'agent-assignment:health:' + hash('incident')
    work.assignment!.initiativeSource = 'health'
    const before = continueLimit(work, held)
    work.history.push({
      id: 'verified',
      actor: 'sky',
      kind: 'recheck',
      at: now,
      summary: 'Tested the repair.',
      recoveryKey: hash('incident'),
      retryOf: held[3].id,
    })
    assert({
      given: 'four cutoffs and a single recheck tied to the fourth attempt',
      should: 'allow only that retry and keep the limit after another cutoff',
      actual: [!!ordinary, !!before, !!continueLimit(work, held), !!continueLimit(work, runs)],
      expected: [false, true, false, true],
    })
  })
})

test('The same failing operation on multiple projects has a single incident and no false recovery', async () => {
  await withAssignment('Check the sample.', async (store) => {
    let time = 0
    const monitor = operationalMonitor(store.stateDir, () => ++time)
    const issue = { kind: 'failed' as const, signature: hash('sample error'), attempts: 1 }
    const a = { subject: hash('a'), run: hash('1'), issue }
    const b = { subject: hash('b'), run: hash('2'), issue }
    const initial = await monitor.assignments([a, b])
    const id = initial.get(a.subject)!
    const read = () => operationStatus(store.stateDir, store.notebookRoot, store.today(), id)
    await monitor.assignments([a, b])
    const before = await read()
    const good = { subject: a.subject, run: hash('3'), verified: true }
    await monitor.assignments([good, b])
    const afterOne = await read()
    await monitor.assignments([good])
    assert({
      given: 'one healthy follow-up and one removed project',
      should: 'deduplicate the investigation and never treat disappearance as success',
      actual: [
        id === initial.get(b.subject),
        before.state === 'failing' && before.issue.attempts,
        afterOne.state,
        (await read()).state,
      ],
      expected: [true, 2, 'failing', 'unknown'],
    })
  })
})

test('A positive host probe cannot release a start hold, pending action, disabled scheduler or stale grant', async () => {
  await withAssignment('Check the sample.', async (store, id) => {
    const work = (await store.get(id))!
    const grant = await store.getGrant(id)
    const monitor = operationalMonitor(store.stateDir)
    const ready = spyOn(shared, 'sharedModelReady').mockResolvedValue(true)
    const last = {
      id: 'attempt',
      workstreamId: id,
      trigger: 'scheduled' as const,
      status: 'failed' as const,
      summary: 'Limit',
      error: 'Limit',
      started: now,
      finished: now,
      sequence: 1,
      ownerAction: lastOwnerAction(work),
      grantRevision: grant.revision,
      artifactIds: [],
      modelFailure: failure('daily_requests', 'request', 429),
    }
    try {
      work.sky.error = 'Limit'
      const saved = await store.put(work, work.revision)
      await store.putRun(last)
      const check = async (snapshot = saved, active = true) =>
        (await checkAssignments(store, [snapshot], monitor, now, async () => active)).queued.length
      const hold = await check({ ...saved, assignment: { ...saved.assignment!, awaitingGoAhead: true } })
      const pending = await check({
        ...saved,
        assignment: {
          ...saved.assignment!,
          progress: {
            summary: 'Waiting',
            notes: 'Await an answer',
            resumeAt: now,
            waitForAction: 'order',
          },
        },
      })
      const disabled = await check(saved, false)
      await store.putRun({ ...last, grantRevision: 'stale' })
      const stale = await check()
      await store.putRun(last)
      await writeFile(
        join(store.stateDir, id + '.actions.json'),
        JSON.stringify({
          brief: saved.assignment!.requestHash,
          entries: [{ key: 'a', op: 'send', state: 'unconfirmed', target: 'example', requiresExecution: true }],
        }),
      )
      const unknown = await check()
      assert({
        given: 'a daily limit reset with outstanding owner or broker decisions',
        should: 'never retry the action or clear a hold',
        actual: [hold, pending, disabled, stale, unknown, (await store.get(id))?.revision === saved.revision],
        expected: [0, 0, 0, 0, 0, true],
      })
    } finally {
      ready.mockRestore()
    }
  })
})

test('A guest key error requires evidence of a lost shared connection before any automatic retry', async () => {
  await withAssignment('Review the catalog.', async (store, id) => {
    const monitor = operationalMonitor(store.stateDir)
    const work = (await store.get(id))!
    const grant = await store.getGrant(id)
    work.sky.error = MISSING_ANTHROPIC_KEY
    const saved = await store.put(work, work.revision)
    const last = {
      id: 'second',
      workstreamId: id,
      status: 'failed' as const,
      trigger: 'scheduled' as const,
      summary: 'The attempt stopped.',
      error: MISSING_ANTHROPIC_KEY,
      started: now,
      finished: now,
      sequence: 2,
      sharedModels: false,
      ownerAction: lastOwnerAction(saved),
      grantRevision: grant.revision,
      artifactIds: [],
    }
    const first = { ...last, id: 'first', status: 'completed' as const, error: undefined, sequence: 1 }
    const ready = spyOn(shared, 'sharedModelReady').mockResolvedValue(true)
    try {
      const check = async (active = true) =>
        (await checkAssignments(store, await store.list(), monitor, now, async () => active)).queued.length
      await store.putRun(last)
      const fresh = await check()
      await store.putRun(first)
      const local = await check()
      await store.putRun({ ...first, sharedModels: true })
      await store.putRun({ ...last, modelFailure: failure('disabled') })
      const refused = await check()
      await store.putRun({ ...last, error: 'Invalid document.' })
      const unrelated = await check()
      await store.putRun({ ...last, grantRevision: 'old' })
      const stale = await check()
      const probes = ready.mock.calls.length
      await store.putRun(last)
      const paused = await check(false)
      const file = join(store.stateDir, id + '.actions.json')
      const action = { key: 'placed', op: 'send', target: 'example', requiresExecution: true }
      const receipt = (state: string) =>
        writeFile(file, JSON.stringify({ brief: saved.assignment!.requestHash, entries: [{ ...action, state }] }))
      await receipt('unconfirmed')
      const uncertain = await check()
      const unchanged = (await store.get(id))!.revision === saved.revision
      await receipt('completed')
      const confirmed = await check()
      const repeat = await check()
      assert({
        given: 'a local key failure, a refusal, a changed grant and an action with no confirmed outcome',
        should: 'only queue the original job once after the host and all earlier effects are confirmed',
        actual: [fresh, local, refused, unrelated, stale, probes, paused, uncertain, unchanged, confirmed, repeat],
        expected: [0, 0, 0, 0, 0, 0, 0, 0, true, 1, 0],
      })
    } finally {
      ready.mockRestore()
    }
  })
})
