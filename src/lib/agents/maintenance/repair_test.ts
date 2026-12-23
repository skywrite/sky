import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { assignmentTerminal } from '#lib/workstreams/terminalAssignment.ts'
import { assert, test } from '#test'
import { withAssignment } from '../../../test/assignmentTrial.ts'
import type { TerminalHarness } from '../terminal/mod.ts'
import type { TerminalResult } from '../terminal/outcome.ts'
import { operationalIssues, operationalMonitor, operationStatus } from './health.ts'
import { checkRecovery, repairOperation, waitingForRetry } from './repair.ts'

const diagnosis: TerminalResult = {
  outcome: 'completed',
  report: 'A local worker setting points to an old directory.',
  changes: [],
  checks: ['Checked the directory.'],
  evidence: ['The assigned path is missing.'],
  outstanding: [],
}
const repair: TerminalResult = {
  ...diagnosis,
  report: 'Restored the worker setting.',
  changes: ['Restored the local path.'],
  checks: ['Checked the worker configuration.'],
  rollback: 'Restore the saved setting.',
}

async function setup(store: WorkstreamStore, key: string, run: TerminalHarness) {
  const monitor = operationalMonitor(store.stateDir)
  const fail = () => monitor.automation(null, true)
  await fail()
  await fail()
  await fail()
  const [issue] = await operationalIssues(store.stateDir)
  const work = (await store.get(key))!
  const grant = await store.getGrant(key)
  const read = () => operationStatus(store.stateDir, store.notebookRoot, store.today(), issue.id)
  const attempt = (baseline?: number) =>
    repairOperation(
      read,
      assignmentTerminal(store, work, grant.revision, run, true),
      AbortSignal.timeout(5000),
      '',
      baseline,
    )
  const recover = () =>
    monitor.automation({
      id: 'good',
      owner: 1,
      input: {},
      status: 'complete',
      result: { considered: 0, ran: [], notDue: [], stoodDown: [], unknownKeys: [], charterErrors: [] },
    })
  return { attempt, fail, read, recover }
}

async function fixture(run: TerminalHarness, trial: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  return withAssignment('Repair the scheduled worker.', async (store, id) => trial(await setup(store, id, run)))
}

test('A repair waits for the service and survives an assignment restart without repeated edits', async () => {
  let calls = 0
  await fixture(
    async () => (++calls === 1 ? diagnosis : repair),
    async ({ attempt, fail, read }) => {
      const first = await attempt()
      if (!('wait' in first)) throw new Error('Expected verification to remain pending.')
      const early = await checkRecovery(read)
      await fail()
      await fail()
      const waiting = waitingForRetry(await read(), first.wait)
      await fail()
      const result = await attempt(first.wait)
      assert({
        given: 'a completed repair and three more failed worker attempts',
        should: 'stop with evidence and undo steps for the owner, without another repair or false success',
        actual: [
          early.verified,
          waiting,
          waitingForRetry(await read(), first.wait),
          calls,
          'report' in result && !!result.report.question && result.report.draft.includes(repair.rollback!),
        ],
        expected: [false, true, false, 2, true],
      })
    },
  )
})

test('A prior recovery needs no intervention, but a missing repair journal still needs attention', async () => {
  let calls = 0
  await fixture(
    async () => {
      calls++
      return diagnosis
    },
    async ({ attempt, recover }) => {
      await recover()
      const resolved = await attempt()
      const missing = await attempt(3)
      assert({
        given: 'the service recovered before work began, or a previous run recorded changes with no surviving journal',
        should: 'distinguish prior recovery from missing change history without launching any terminal session',
        actual: [
          calls,
          'report' in resolved && !resolved.report.question && resolved.report.draft.includes('No repair was needed.'),
          'report' in missing && missing.report.question.includes('repair history is incomplete'),
        ],
        expected: [0, true, true],
      })
    },
  )
})

test('Recovery during diagnosis cancels the repair and verifies the original operation', async () => {
  let calls = 0
  let onInspect: () => Promise<void>
  await fixture(
    async () => {
      calls++
      await onInspect()
      return diagnosis
    },
    async ({ attempt, read, recover }) => {
      onInspect = recover
      const result = await attempt()
      assert({
        given: 'the service independently completes the failed operation before repair begins',
        should: 'report recovery without starting a second terminal session',
        actual: [
          calls,
          (await checkRecovery(read)).verified,
          'report' in result && result.report.draft.includes('No repair was needed.'),
        ],
        expected: [1, true, true],
      })
    },
  )
})

test('Incomplete evidence, unauthorized changes and denied repairs require owner attention', async () => {
  for (const [first, second] of [
    [{ ...diagnosis, checks: [] }],
    [{ ...diagnosis, changes: ['Changed a setting during inspection.'] }],
    [diagnosis, { ...repair, outcome: 'blocked', outstanding: ['Requires permission.'] }],
    [diagnosis, { ...repair, rollback: undefined }],
  ] as [TerminalResult, TerminalResult?][]) {
    let calls = 0
    await fixture(
      async () => (++calls === 1 ? first : second!),
      async ({ attempt }) => {
        const result = await attempt()
        assert({
          given: 'an incomplete diagnosis or repair result',
          should: 'stop with a private question at the affected stage',
          actual: [calls, 'report' in result && !!result.report.question],
          expected: [second ? 2 : 1, true],
        })
      },
    )
  }
})

test('An interrupted repair is never repeated automatically', async () => {
  let calls = 0
  await fixture(
    async () => {
      if (++calls === 1) return diagnosis
      throw new Error('Interrupted while changing a setting')
    },
    async ({ attempt }) => {
      await attempt().catch(() => undefined)
      const result = await attempt()
      assert({
        given: 'an interruption after saving the repair request but before receiving the result',
        should: 'preserve the journal and require a check for partial changes',
        actual: [calls, 'report' in result && result.report.draft.includes('partial changes')],
        expected: [2, true],
      })
    },
  )
})
