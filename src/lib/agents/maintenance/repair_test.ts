import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { assignmentTerminal } from '#lib/agents/work/terminalAssignment.ts'
import { assert, test } from '#test'
import { withAssignment } from '../../../test/assignmentTrial.ts'
import type { TerminalHarness } from '../terminal/mod.ts'
import { observedOutcome, type TerminalResult } from '../terminal/outcome.ts'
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

async function setup(store: AssignmentStore, key: string, run: TerminalHarness) {
  const monitor = operationalMonitor(store.stateDir)
  const fail = () => monitor.automation(null, true)
  await fail()
  await fail()
  await fail()
  const [issue] = await operationalIssues(store.stateDir)
  const work = (await store.get(key))!
  const grant = await store.getGrant(key)
  const read = () => operationStatus(store.stateDir, store.notebookRoot, store.today(), issue.id)
  const attempt = (baseline?: number, limit?: number) =>
    repairOperation(
      read,
      assignmentTerminal(store, work, grant.revision, run, true, limit),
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
      return observedOutcome(diagnosis, false, false)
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

test('Automatic output logs are evidence through diagnosis and verification, never a repair', async () => {
  const log = '/tmp/pi-bash-0123456789abcdef.log'
  const reports: TerminalResult[] = [
    {
      ...diagnosis,
      changes: ['No file or service changes were made. The terminal harness saved an oversized output to ' + log + '.'],
      checks: [],
    },
    { ...diagnosis, changes: ['Full output: ' + log] },
    { ...diagnosis, changes: [log] },
  ]
  let calls = 0
  await fixture(
    async () => reports[calls++],
    async ({ attempt }) => {
      const result = await attempt()
      if (!('report' in result)) throw new Error('A diagnostic log cannot establish that a repair was made.')
      const restarted = await attempt(3)
      assert({
        given: 'a persistent failure and three missions that only spilled output to temporary files',
        should: 'keep the logs visible, ask about the unresolved failure and refuse a missing repair on restart',
        actual: [
          calls,
          result.report.draft.split('### Diagnostic Output').length - 1,
          result.report.draft.includes('### Changes'),
          result.report.question.includes('without a recorded repair'),
          'report' in restarted && restarted.report.question.includes('repair history is incomplete'),
        ],
        expected: [3, 3, false, true, true],
      })
    },
  )
})

test('Changes alongside diagnostic output stay visible even after a successful retry', async () => {
  const log = '/tmp/pi-bash-abcdef0123456789.log'
  for (const entry of [
    'Edited a worker setting.',
    'Wrote a script and saved output to ' + log,
    log + '.bak',
    '/tmp/worker.log',
  ]) {
    let calls = 0
    await fixture(
      async () => {
        calls++
        return { ...diagnosis, changes: [log, entry] }
      },
      async ({ attempt, recover }) => {
        await attempt()
        await recover()
        const result = await attempt()
        if (!('report' in result)) throw new Error('Missing report.')
        assert({
          given: 'a terminal log and a possible write in the same investigation',
          should: 'keep the decision open and show the possible write separately from the log',
          actual: [
            calls,
            result.report.question.includes('kept or undone'),
            result.report.draft.includes('### Changes\n\n- ' + entry),
            result.report.draft.includes('### Diagnostic Output\n\n- ' + log),
          ],
          expected: [1, true, true, true],
        })
      },
    )
  }
})

test('Missing proof can be gathered across scans without repeating the repair or asking the owner', async () => {
  const calls: Parameters<TerminalHarness>[0][] = []
  const reports = [
    observedOutcome({ ...diagnosis, checks: [] }, false, false),
    diagnosis,
    observedOutcome({ ...repair, rollback: undefined }, true, true),
    { ...repair, changes: [], report: 'Read the updated setting and its backup.' },
  ]
  await fixture(
    async (mission) => {
      calls.push(mission)
      return reports[calls.length - 1]
    },
    async ({ attempt, recover }) => {
      const stages: boolean[] = []
      for (let i = 0; i < 3; i++) stages.push('defer' in (await attempt(undefined, 1)))
      const pending = await attempt(undefined, 1)
      if (!('wait' in pending)) throw new Error('Expected to wait for the service.')
      await recover()
      const result = await attempt(pending.wait)
      if (!('report' in result)) throw new Error('Expected a verified report.')
      assert({
        given: 'a diagnosis with no observations, a failed check and missing undo steps, with one mission per scan',
        should: 'identify the gaps and keep both original results and both follow-ups in the final report',
        actual: [
          stages,
          calls.map((m) => !!m.constraints?.includes('Read-only')),
          calls[1].context?.includes('No tool succeeded'),
          calls[1].context?.includes('concrete check'),
          calls[3].context?.includes('last tool call failed'),
          calls[3].context?.includes('undo steps'),
          calls[3].constraints?.includes('Do not repeat'),
          result.report.question,
          [diagnosis.report, repair.changes[0], repair.rollback!, reports[3].report].every((part) =>
            result.report.draft.includes(part),
          ),
        ],
        expected: [[true, true, true], [true, true, false, true], true, true, true, true, true, '', true],
      })
    },
  )
})

test('Unresolved checks, unauthorized changes and denied repairs require a specific decision', async () => {
  for (const reports of [
    [
      { ...diagnosis, checks: [] },
      { ...diagnosis, checks: [] },
    ],
    [{ ...diagnosis, changes: ['Changed a setting during inspection.'] }],
    [diagnosis, { ...repair, outcome: 'blocked', outstanding: ['Requires permission.'] }],
    [diagnosis, { ...repair, rollback: undefined }, diagnosis],
    [{ ...diagnosis, checks: [] }, repair],
    [{ ...diagnosis, outcome: 'blocked' }],
  ] as TerminalResult[][]) {
    let calls = 0
    await fixture(
      async () => reports[calls++],
      async ({ attempt }) => {
        await attempt()
        const result = await attempt()
        assert({
          given: 'an incomplete diagnosis or repair result',
          should: 'stop at the boundary or after one failed recheck and preserve the decision on restart',
          actual: [calls, 'report' in result && result.report.question.endsWith('?')],
          expected: [reports.length, true],
        })
      },
    )
  }
})

test('Undo instructions alongside only a log cannot prove a repair or be dismissed after recovery', async () => {
  let calls = 0
  await fixture(
    async () => (++calls === 1 ? diagnosis : { ...repair, changes: ['/tmp/pi-bash-abcdef0123456789.log'] }),
    async ({ attempt, recover }) => {
      const failed = await attempt()
      await recover()
      const retried = await attempt()
      assert({
        given: 'a repair that lists only a log yet says to restore a setting',
        should: 'ask about the unaccounted change and retain undo instructions even if the next retry succeeds',
        actual: [failed, retried].map(
          (result) =>
            'report' in result &&
            result.report.question.includes('undo instructions') &&
            result.report.draft.includes(repair.rollback!),
        ),
        expected: [true, true],
      })
    },
  )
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
