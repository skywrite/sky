import { afterAll, beforeAll, spyOn } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { APICallError, simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import * as broker from '#lib/agents/broker/client.ts'
import { failure, ModelRejection } from '#lib/agents/inference/rejection.ts'
import { operationalMonitor } from '#lib/agents/maintenance/health.ts'
import { recoverAssignments } from '#lib/agents/recovery.ts'
import * as activity from '#lib/agents/software/activity.ts'
import * as jobs from '#lib/agents/terminal/jobs.ts'
import * as terminal from '#lib/agents/terminal/mod.ts'
import { defaultWorkPolicy } from '#lib/agents/workPolicy.ts'
import { hash } from '#lib/jobs/files.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { guestAssignments } from '#service/handler/agents/assignments.ts'
import { MISSING_ANTHROPIC_KEY } from '#shared/ai/llm/anthropicProvider.ts'
import * as models from '#shared/ai/models.ts'
import * as shared from '#shared/ai/sharedInference.ts'
import { assert, test } from '#test'
import { archivedAgentApp } from '#test/archivedAgentApp.ts'
import { appBuilder } from '#test/legacyWork/appBuilder.ts'
import { runAssignment } from '#test/legacyWork/runner.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { now, withAssignment } from '../../../test/assignmentTrial.ts'
import { appBrief } from './appBuilder.ts'
import { openPreviews } from './assignment.ts'
import { assignmentActions } from './assignmentActions.ts'
import { assignmentChecks } from './assignmentChecks.ts'
import { updateAssignmentTodos } from './assignmentProgress.ts'
import { assignmentWorkspace, assignmentWorkspaceKey } from './assignmentWorkspace.ts'
import { readServerBuild } from './serverBuild.ts'
import type { AssignmentStore } from './store.ts'
import { assignmentTerminal, unfinishedMission, type AppAttempt } from './terminalAssignment.ts'
import type { AssignmentRun } from './types.ts'

const mission = {
  objective: 'Inspect the committed readers and compare the notebook formats.',
  constraints: 'Report only.',
}
const report = 'The new reader still accepts the old heading.'
const done = {
  outcome: 'completed' as const,
  report,
  checks: ['Ran the reader.'],
  evidence: [report],
  changes: [],
  outstanding: [],
}
const followUp = { objective: 'Run the candidate reader on a copy.' }
const blocked = { category: 'question', scope: 'assignment', reason: 'All remaining steps require the missing input.' }
const decision = { ...blocked, summary: 'Inspected.', draft: report, question: 'Which reader is required?' }

// A preset pinned to an agent task on this machine would bypass the aiModel mocks and reach a real model.
let pins: { mockRestore: () => void }
beforeAll(() => {
  pins = spyOn(models, 'getTaskAssignments').mockReturnValue({})
})
afterAll(() => pins.mockRestore())

async function fixture(check: (store: AssignmentStore, work: WorkstreamRecord, grant: string) => Promise<void>) {
  const lock = spyOn(activity, 'betweenUpdates').mockImplementation(async (run) => run())
  try {
    await withAssignment(mission.objective, async (store, id) =>
      check(store, (await store.get(id))!, (await store.getGrant(id)).revision),
    )
  } finally {
    lock.mockRestore()
  }
}

function step(id: string, toolName: string, input: unknown) {
  return multiStep([{ id, toolName, input }])
}

function multiStep(calls: { id: string; toolName: string; input: unknown }[]) {
  return {
    stream: simulateReadableStream<LanguageModelV4StreamPart>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        ...calls.map(({ id, toolName, input }) => ({
          type: 'tool-call' as const,
          toolCallId: id,
          toolName,
          input: JSON.stringify(input),
        })),
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ],
    }),
  }
}

test('An interrupted terminal job survives a conflicting objective, a saved correction and a restart', async () => {
  await fixture(async (store, work, grant) => {
    const jobsSeen: string[] = []
    const journal = assignmentTerminal(
      store,
      work,
      grant,
      async (_mission, _signal, _report, key) => {
        jobsSeen.push(key!)
        throw new Error('Interrupted')
      },
      true,
    )
    await journal.delegate(mission, AbortSignal.timeout(5000)).catch(() => undefined)
    const failure = await journal.delegate(followUp, AbortSignal.timeout(5000)).catch((error: Error) => error.message)
    await store.putRun({
      id: 'legacy-failure',
      workstreamId: work.id,
      status: 'failed',
      trigger: 'scheduled',
      started: now,
      sequence: 1,
      ownerAction: work.history[0].id,
      summary: unfinishedMission,
      error: unfinishedMission,
      grantRevision: grant,
      artifactIds: [],
    })
    work.sky!.error = unfinishedMission
    work.history.push({
      id: 'correction',
      actor: 'human',
      kind: 'steer',
      at: now,
      summary: 'Check the original format first.',
    })
    await store.put(work, work.revision)
    const monitor = operationalMonitor(store.stateDir)
    const check = (enabled: boolean) =>
      recoverAssignments(
        store,
        now,
        async () => enabled,
        async () => undefined,
        monitor,
      )
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const run = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (...args) => {
      jobsSeen.push(args[3]!)
      return done
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({
      model: new MockLanguageModelV4({
        doStream: [
          step('wrong', 'delegate_to_terminal_agent', followUp),
          step('continue', 'resume_terminal_mission', {}),
          step('saved', 'save_progress', { summary: report, notes: 'Check the remaining reader.' }),
        ],
      }),
    })
    try {
      const paused = await check(false)
      const first = await check(true)
      const second = await check(true)
      const resumed = await runAssignment({ store, id: work.id, now, trigger: 'scheduled' })
      const saved = (await store.get(work.id))!
      assert({
        given: 'a previous supervisor failed before continuing an unfinished job and owner guidance arrived',
        should: 'respect a pause, recheck once, refuse a new objective and continue only the saved job in place',
        actual: [
          failure,
          paused.queued.length,
          first.queued.length,
          second.queued.length,
          resumed.status,
          saved.assignment?.progress?.notes,
          saved.assignment?.retries,
          saved.history.filter((h) => h.retryOf === 'legacy-failure').length,
          (await store.getGrant(work.id)).revision === grant,
          run.mock.calls.map((call) => call[0]),
          jobsSeen.length,
          jobsSeen[0] === jobsSeen[1],
        ],
        expected: [
          unfinishedMission,
          0,
          1,
          0,
          'completed',
          'Check the remaining reader.',
          1,
          1,
          true,
          [mission],
          2,
          true,
        ],
      })
    } finally {
      select.mockRestore()
      run.mockRestore()
      guest.mockRestore()
    }
  })
})

test('A change of coding budget preserves earlier mission evidence', async () => {
  await fixture(async (store, work, grant) => {
    const terminal = assignmentTerminal(store, work, grant, async () => done, false, 8)
    for (let i = 0; i < 5; i++) await terminal.delegate({ objective: 'Run check ' + i }, new AbortController().signal)
    const reset = assignmentTerminal(store, work, grant, async () => done)
    await reset.recover()
    assert({
      given: 'five saved missions on Developer and a reset to Standard',
      should: 'keep all five reports and use the new per-attempt budget',
      actual: [terminal.pauseReason(), reset.evidence().length, reset.remaining()],
      expected: [undefined, 5, 4],
    })
  })
})

test('The supervisor keeps private findings across an interruption before its first handoff', async () => {
  await fixture(async (store, work) => {
    const folder = 'ed23ff46-8a72-44ed-a921-149c5752fa6e'
    const read = { op: 'folder.read', folder, path: 'Sample.png', version: 'd'.repeat(32) }
    const note = 'Sample shows a cobalt mark. Verify it against the catalog.'
    const stale = 'An obsolete finding from the superseded turn.'
    const path = 'observations.tsv'
    const content = 'sample-017\tcobalt\tunconfirmed'
    const summary = 'Checked the sample. Continuing the comparison.'
    const next = [
      step('inspect', 'linked_folders', { request: read }),
      step('record', 'save_note', { note }),
      step('index', 'workspace', { request: { op: 'write', path, content } }),
      step('obsolete', 'save_note', { note: stale }),
      step('resume', 'workspace', { request: { op: 'read', path } }),
      step('check', 'verify_outcome', { draft: 'The mark is unconfirmed.' }),
      step('handoff', 'save_progress', { summary, notes: 'Compare the original source.' }),
    ]
    let turn = 0
    const model = new MockLanguageModelV4({
      doStream: async () => {
        if (turn === 3) {
          const latest = (await store.get(work.id))!
          await store.put({ ...latest, title: 'Updated sample review' }, latest.revision)
        }
        return next[turn++]
      },
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    const reads = spyOn(broker, 'requestBroker').mockResolvedValue({
      ok: true,
      message: 'Read the sample.',
      image: { mediaType: 'image/jpeg', data: 'YWJj' },
    })
    let review: unknown
    const run = (at: string) =>
      runAssignment({
        store,
        id: work.id,
        now: at,
        trigger: 'scheduled',
        verifyAction: async (evidence) => {
          review = evidence
          return {
            satisfied: false,
            rationale: 'No verified source.',
            missingInputs: ['Catalog'],
            artifactEvidence: [],
            sourceEvidence: [],
            requiresExternalResult: false,
          }
        },
      })
    const prompt = (index: number) => JSON.stringify(model.doStreamCalls[index]?.prompt ?? [])
    try {
      const interrupted = await run(now)
      const before = await store.get(work.id)
      const resumed = await run('2025-06-01 12:05')
      const after = await store.get(work.id)
      const visible = JSON.stringify([before, after, await store.runs(work)])
      assert({
        given: 'a preview, two private writes and an assignment revision before another tool call',
        should: 'explain the preview limit, stop the stale write, recover notes and read the file in a new turn',
        actual: {
          status: [
            interrupted.status,
            before?.assignment?.progress,
            resumed.status,
            after?.assignment?.progress?.summary,
          ],
          preview: [prompt(1).includes('At most 2 recent previews'), reads.mock.calls.length],
          recovery: [
            prompt(4).includes(note),
            prompt(4).includes(stale),
            prompt(4).includes(path),
            prompt(4).includes('sample-017'),
            prompt(5).includes('sample-017'),
          ],
          privacy: [
            visible.includes(note),
            visible.includes('cobalt'),
            !!review,
            JSON.stringify(review ?? {}).includes('cobalt'),
          ],
          artifacts: after?.artifacts.length,
        },
        expected: {
          status: ['interrupted', undefined, 'completed', summary],
          preview: [true, 1],
          recovery: [true, false, true, false, true],
          privacy: [false, false, true, false],
          artifacts: 0,
        },
      })
    } finally {
      reads.mockRestore()
      select.mockRestore()
      guest.mockRestore()
    }
  })
})

test('An item question keeps the project ready for the next scheduled attempt without an owner reply', async () => {
  await fixture(async (store, work) => {
    const summary = 'One item checked. Continuing the catalog.'
    const question = 'Which finish do you prefer?'
    const draft = 'Desk lamp at example.org. Finish unconfirmed.'
    const reason = 'Leave the lamp open. Check the next desk.'
    const folder = 'ed23ff46-8a72-44ed-a921-149c5752fa6e'
    const read = { op: 'folder.read', folder, path: 'Desk.png', version: 'd'.repeat(32) }
    const model = new MockLanguageModelV4({
      doStream: [
        step('lookup', 'delegate_to_terminal_agent', {
          objective: 'Check the public listing at example.org read-only.',
        }),
        step('one', 'ask_owner', {
          category: 'decision',
          scope: 'item',
          reason,
          summary,
          draft,
          question,
          todos: [{ title: 'Check the next desk', done: false }],
        }),
        step('read', 'linked_folders', { request: read }),
        step('write', 'linked_folders', { request: { op: 'folder.mkdir', folder, path: 'Verified' } }),
        step('more', 'save_progress', {
          summary: 'Desk checked.',
          notes: 'Check the last chair.',
          todos: [{ title: 'Check the next desk', done: true }],
        }),
        step('end', 'ask_owner', { ...decision, question, draft }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    const calls = spyOn(terminal, 'delegateToTerminalAgent').mockResolvedValue({
      ...done,
      outcome: 'blocked',
      report: 'Website denied the lookup.',
    })
    const reads = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Desk photo.' })
    const run = (at: string) => runAssignment({ store, id: work.id, now: at, trigger: 'scheduled' })
    try {
      const initial = await run(now)
      const project = (await store.get(work.id))!
      assert({
        given: 'a blocked public lookup and one open preference in a larger batch',
        should: 'keep the question visible, with no approvable draft or project hold',
        actual: [
          initial.status,
          initial.preview,
          project.activities[0].state,
          project.activities[0].waitingFor,
          project.assignment?.progress?.notes,
          project.artifacts.length,
          project.activities[1].title,
          calls.mock.calls.length,
        ],
        expected: [
          'completed',
          { category: 'decision', summary, question, report: draft },
          'ready',
          '',
          reason,
          0,
          'Check the next desk',
          1,
        ],
      })
      const next = await run('2025-06-01 12:05')
      const prompt = JSON.stringify(model.doStreamCalls[2].prompt)
      const end = await run('2025-06-01 12:10')
      const stopped = (await store.get(work.id))!
      const later = await run('2025-06-01 12:15')
      assert({
        given: 'no reply, then a genuine assignment-wide blocker after the other items were checked',
        should: 'resume with the partial result, wait only at the end, and avoid a retry loop',
        actual: [
          next.status,
          prompt.includes(question),
          prompt.includes(reason),
          prompt.includes(draft),
          end.status,
          stopped.activities[0].state,
          stopped.activities[0].waitingFor,
          later.status,
          model.doStreamCalls.length,
          reads.mock.calls.map(([request]) => request),
        ],
        expected: [
          'completed',
          true,
          true,
          true,
          'completed',
          'waiting',
          question,
          'nothing',
          6,
          [read, { op: 'folder.mkdir', folder, path: 'Verified' }],
        ],
      })
    } finally {
      reads.mockRestore()
      calls.mockRestore()
      select.mockRestore()
      guest.mockRestore()
    }
  })
})

test('The supervisor can save work, let a tested local change reload, and verify it on a later turn', async () => {
  await fixture(async (store, work) => {
    const summary = 'Prepared a faster index.'
    const preview = {
      category: 'decision',
      summary: 'One chapter loads twice as fast.',
      question: 'Is search latency important too?',
    }
    const notes = 'After reload, compare the running reader against the saved timings.'
    const title = 'Measure the updated reader'
    const published = '2025-06-01 12:03'
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', 'delegate_to_terminal_agent', mission),
        step('sample', 'share_progress', preview),
        step('b', 'save_progress', { summary, notes, resumeInMinutes: 5, todos: [{ title, done: false }] }),
        step('c', 'delegate_to_terminal_agent', followUp),
        step('d', 'finish_assignment', {
          summary: 'Verified the running reader.',
          draft: report,
          todos: [{ title, done: true }],
        }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const calls = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (request) =>
      request.objective === mission.objective ? { ...done, report: summary } : done,
    )
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    let reviews = 0
    const run = (at: string) =>
      runAssignment({
        store,
        id: work.id,
        now: at,
        reportTime: () => (at === now ? published : at),
        trigger: 'scheduled',
        verifyAction: async () => {
          reviews++
          return {
            satisfied: true,
            rationale: 'Checked both results.',
            artifactEvidence: [report],
            sourceEvidence: [
              { sourceId: 'terminal-1', quote: summary },
              { sourceId: 'terminal-2', quote: report },
            ],
            requiresExternalResult: false,
            missingInputs: [],
          }
        },
      })
    try {
      const saved = await run(now)
      const early = await run('2025-06-01 12:04')
      const first = await store.get(work.id)
      assert({
        given: 'an owner question posted several minutes into the assignment',
        should: 'preserve its publication time through a later wake',
        actual: [saved.samples?.[0]?.at, (await workDetails(store, work.id))?.requestAtUTC],
        expected: [published, published],
      })
      assert({
        given: 'a continuing tool turn and an early wake',
        should: 'save the agent’s notes with no draft, review, question or further model call',
        actual: [
          saved.status,
          saved.preview,
          early.status,
          first?.assignment?.progress?.notes,
          first?.artifacts.length,
          first?.activities[0].state,
          reviews,
          select.mock.calls.length,
        ],
        expected: ['completed', preview, 'nothing', notes, 0, 'ready', 0, 1],
      })
      await run('2025-06-01 12:05')
      const end = await store.get(work.id)
      const prompt = JSON.stringify(model.doStreamCalls[3].prompt)
      assert({
        given: 'the next scheduled turn',
        should: 'recover the to-do and progress, preserve terminal evidence and review only the final result',
        actual: [
          prompt.includes(notes),
          prompt.includes(preview.question),
          prompt.includes(title),
          calls.mock.calls.map(([request]) => request.objective),
          end?.activities[1].state,
          end?.activities[0].actionVerification?.outcome,
          end?.assignment?.progress,
          reviews,
        ],
        expected: [true, true, true, [mission.objective, followUp.objective], 'done', 'accepted', undefined, 1],
      })
    } finally {
      select.mockRestore()
      calls.mockRestore()
      guest.mockRestore()
    }
  })
})

test('The guest supervisor receives failed verification, commissions new work and checks the exact revision', async () => {
  await fixture(async (store, work, grant) => {
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', 'delegate_to_terminal_agent', mission),
        step('b', 'finish_assignment', { summary: 'Inspected.', draft: 'The diff looks safe.' }),
        step('c', 'delegate_to_terminal_agent', followUp),
        step('d', 'verify_outcome', { draft: report }),
        step('e', 'finish_assignment', { summary: 'Verified.', draft: report }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const phases: unknown[] = []
    const run = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (request) => {
      phases.push((await store.runs(work))[0]?.phase)
      return request.objective === mission.objective ? { ...done, report: 'Diff inspected.' } : done
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      let checks = 0
      const result = await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async (context) => {
          checks++
          const complete = checks > 1
          phases.push((await store.runs(work))[0]?.phase)
          return {
            satisfied: complete,
            rationale: complete ? report : 'Rehearse on a copy first.',
            artifactEvidence: [complete ? report : 'The diff looks safe.'],
            missingInputs: complete ? [] : ['Reader evidence'],
            sourceEvidence: [
              { sourceId: 'terminal-1', quote: 'Diff inspected.' },
              ...(complete ? [{ sourceId: 'terminal-2', quote: report }] : []),
            ],
            requiresExternalResult: false,
          }
        },
      })
      const saved = await store.get(work.id)
      const resumed = assignmentTerminal(store, saved!, grant, async () => {
        throw new Error('Replayed')
      })
      const memory = await resumed.recover()
      assert({
        given: 'a rejected draft and a narrower second mission',
        should:
          'return feedback, persist both results, check each distinct draft and summary once and stop for owner review',
        actual: [
          result.status,
          select.mock.calls.map(([role]) => role),
          run.mock.calls.map(([request]) => request),
          checks,
          JSON.stringify(model.doStreamCalls[2]?.prompt).includes('Rehearse on a copy first.'),
          saved?.activities[0]?.actionVerification?.outcome,
          saved?.activities[0]?.state,
          memory.missions.length,
          (await resumed.delegate(mission, new AbortController().signal)).report,
          phases,
        ],
        expected: [
          'completed',
          ['reasoning'],
          [mission, followUp],
          3,
          true,
          'accepted',
          'waiting',
          2,
          'Diff inspected.',
          ['terminal', 'terminal_review', 'terminal', 'terminal_review', 'terminal_review'],
        ],
      })
    } finally {
      select.mockRestore()
      run.mockRestore()
      guest.mockRestore()
    }
  })
})

test('Earlier single-report receipts survive upgrades without replay', async () => {
  await fixture(async (store, work, grant) => {
    const key = hash(JSON.stringify([work.id, work.assignment!.requestHash, undefined]))
    await writeFile(join(store.stateDir, work.id + '.terminal.json'), JSON.stringify({ key, attempt: 0, report }))
    const requests: string[] = []
    const terminal = assignmentTerminal(store, work, grant, async (mission) => {
      requests.push(mission.objective)
      return done
    })
    const memory = await terminal.recover()
    const cached = await terminal.delegate(mission, AbortSignal.timeout(5000))
    const verify = 'Inspect the existing result without repeating the original operation.'
    await terminal.delegate({ objective: verify }, AbortSignal.timeout(5000))
    assert({
      given: 'a completed receipt written before structured reporting',
      should: 'keep the finding as unverified evidence and allow a distinct verification without replay',
      actual: [memory.missions[0]?.result?.outcome, cached.report, requests],
      expected: ['partial', report, [verify]],
    })
  })
})

test('Canceling a running project interrupts its terminal session', async () => {
  await fixture(async (store, work, grant) => {
    const worker = assignmentTerminal(store, work, grant, async (_mission, signal) => {
      await store.put({ ...work, state: 'canceled' }, work.revision)
      return new Promise<typeof done>((resolve) => {
        signal.addEventListener('abort', () => resolve(done), { once: true })
      })
    })
    const result = await worker.delegate(mission, AbortSignal.timeout(4000)).catch((error: Error) => error.message)
    assert({
      given: 'cancellation after the worker starts',
      should: 'stop it and withhold its result from the reviewer',
      actual: [String(result).includes('assignment or its permissions changed'), worker.evidence()],
      expected: [true, []],
    })
  })
})

test('An interrupted assignment waits for a deliberate retry and honors changed grants', async () => {
  await fixture(async (store, work, grant) => {
    let runs = 0
    const signal = new AbortController().signal
    const harness = async () => {
      if (++runs === 1) throw new Error('Interrupted')
      return done
    }
    const start = (attempt: WorkstreamRecord, revision = grant) =>
      assignmentTerminal(store, attempt, revision, harness)
        .delegate(mission, signal)
        .then((result) => result.report)
        .catch((error: Error) => error.message)
    const failed = await start(work)
    const recovery = await start(work)
    const retry = { ...work, assignment: { ...work.assignment!, retries: 1 } }
    const revoked = await start(retry, 'different')
    const finished = await start(retry)
    assert({
      given: 'a missing result, a scheduled recovery, a revoked grant and an explicit retry',
      should: 'warn about partial changes, block unattended replay and run only with current authority',
      actual: [
        failed.includes('partial changes'),
        recovery.includes('before reporting'),
        revoked.includes('permissions changed'),
        finished,
        runs,
      ],
      expected: [true, true, true, report, 2],
    })
  })
})

test('Only a retry of the interrupted mission continues its saved work', async () => {
  await fixture(async (store, work, grant) => {
    const started: string[] = []
    const cleared: unknown[] = []
    const close = spyOn(jobs, 'closeJob').mockImplementation(async (job) => {
      const journal = JSON.parse(await readFile(join(store.stateDir, work.id + '.terminal.json'), 'utf8'))
      cleared.push([job, journal.missions.at(-1).result.report])
    })
    try {
      const signal = new AbortController().signal
      const start = (attempt: WorkstreamRecord, request: { objective: string }) =>
        assignmentTerminal(store, attempt, grant, async (_mission, _signal, _progress, job) => {
          started.push(job!)
          if (started.length === 1) throw new Error('Interrupted')
          return done
        })
          .delegate(request, signal)
          .catch(() => undefined)
      const retried = { ...work, assignment: { ...work.assignment!, retries: 1 } }
      const entry = { id: 'revision', actor: 'human' as const, kind: 'revise', at: now, summary: 'Use the new reader.' }
      const revised = { ...work, history: [...work.history, entry] }
      await start(work, mission)
      await start(work, mission)
      await start(retried, { objective: 'Inspect the readers, starting with what is already done.' })
      await start(retried, mission)
      await start(retried, followUp)
      await start(revised, mission)
      const [first, second, next, other] = started
      assert({
        given: 'an interruption, a reworded retry, a further mission and a revised brief',
        should: 'reuse the saved work for the retry alone and clear each job once its result is recorded',
        actual: [started.length, second === first, new Set([first, next, other]).size, cleared],
        expected: [4, true, 3, [second, next, other].map((job) => [job, report])],
      })
    } finally {
      close.mockRestore()
    }
  })
})

test('An unattended run continues a mission that was cut off, but not one that failed', async () => {
  const error = 'Model access is off.'
  const crashed = { status: 'running' } as const
  const cutOff = { status: 'interrupted' } as const
  const failed = { status: 'failed', error } as const
  const attempts = {
    'the VM lost power': [failed, crashed],
    'time ran out': [failed, cutOff],
    'the last attempt moved on without it': [failed, { status: 'completed' }],
    'the last attempt failed': [cutOff, failed],
    'it failed after saving a draft': [cutOff, { status: 'interrupted', error }],
    'the VM lost power four times in a row': [cutOff, cutOff, cutOff, crashed],
  } as const
  const outcomes: Record<string, unknown> = {}
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  try {
    for (const [name, endings] of Object.entries(attempts)) {
      await fixture(async (store, work, grant) => {
        const started: string[] = []
        await assignmentTerminal(store, work, grant, async (_mission, _signal, _progress, job) => {
          started.push(job!)
          throw new Error('Interrupted')
        })
          .delegate(mission, new AbortController().signal)
          .catch(() => {})
        for (const [n, ending] of endings.entries())
          await store.putRun({
            id: 'attempt-' + n,
            workstreamId: work.id,
            trigger: 'scheduled',
            started: now,
            sequence: n + 1,
            ownerAction: work.history[0]!.id,
            summary: '',
            artifactIds: [],
            ...ending,
          })
        const run = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (...args) => {
          started.push(args[3]!)
          return done
        })
        const select = spyOn(models, 'aiModel').mockReturnValue({
          model: new MockLanguageModelV4({
            doStream: [step('a', 'delegate_to_terminal_agent', mission), step('b', 'ask_owner', decision)],
          }),
        })
        try {
          const result = await runAssignment({ store, id: work.id, now, trigger: 'scheduled' })
          outcomes[name] = [result.status, started.length === 2 && started[0] === started[1]]
        } finally {
          select.mockRestore()
          run.mockRestore()
        }
      })
    }
    assert({
      given: 'a mission without a result, no Retry, and the ways earlier attempts can have ended',
      should: 'continue the same saved work within the daily budget unless something failed',
      actual: outcomes,
      expected: {
        'the VM lost power': ['completed', true],
        'time ran out': ['completed', true],
        'the last attempt moved on without it': ['completed', true],
        'the last attempt failed': ['failed', false],
        'it failed after saving a draft': ['failed', false],
        'the VM lost power four times in a row': ['completed', true],
      },
    })
  } finally {
    guest.mockRestore()
  }
})

test('A model out of reach cuts an attempt off, and anything else that goes wrong is a failure', async () => {
  const call = { url: 'https://api.anthropic.com/v1/messages', requestBodyValues: {} }
  const noKey = new Error(MISSING_ANTHROPIC_KEY)
  const overloaded = new APICallError({ ...call, message: 'Overloaded', statusCode: 529, isRetryable: true })
  const refused = new APICallError({ ...call, message: 'Forbidden', statusCode: 403, isRetryable: false })
  const brokenOff = new APICallError({ ...call, message: 'Broken off', statusCode: 200, isRetryable: true })
  const before = { status: 'interrupted', sharedModels: true } as const
  const checkpoint = { status: 'completed', sharedModels: true } as const
  const cases = {
    'the shared connection went away': { sharing: true, connected: false, error: noKey },
    'restart between successful attempts': { sharing: false, connected: false, error: noKey, before: checkpoint },
    'reconnected before handling the missing key': {
      sharing: false,
      connected: true,
      error: noKey,
      before: checkpoint,
    },
    'unrelated error during restart': {
      sharing: false,
      connected: false,
      error: new Error('Incomplete draft.'),
      before: checkpoint,
    },
    'local-only checkpoint': {
      sharing: false,
      connected: false,
      error: noKey,
      before: { ...checkpoint, sharedModels: false },
    },
    'completed with an error': {
      sharing: false,
      connected: false,
      error: noKey,
      before: { ...checkpoint, error: 'Failed.' },
    },
    'the answer broke off': { sharing: true, connected: true, error: brokenOff, streaming: true },
    'the provider had no room': { sharing: true, connected: true, error: overloaded },
    'still away at the next check': { sharing: false, connected: false, error: noKey, before },
    'reconnected while retrying an interruption': { sharing: false, connected: true, error: noKey, before },
    'the provider refused': { sharing: true, connected: true, error: refused },
    'the agent has no model at all': { sharing: false, connected: false, error: noKey },
    'away, after a failure': {
      sharing: false,
      connected: false,
      error: noKey,
      before: { ...before, error: 'Failed.' },
    },
  }
  const outcomes: Record<string, unknown> = {}
  for (const [name, { sharing, connected, error, streaming, before }] of Object.entries(cases) as [
    string,
    { sharing: boolean; connected: boolean; error: Error; streaming?: boolean; before?: Partial<AssignmentRun> },
  ][])
    await fixture(async (store, work) => {
      if (before)
        await store.putRun({
          id: 'before',
          workstreamId: work.id,
          status: 'interrupted',
          trigger: 'scheduled',
          started: now,
          sequence: 1,
          summary: '',
          artifactIds: [],
          ...before,
        })
      const mocks = [
        spyOn(terminal, 'terminalGuest').mockReturnValue(true),
        spyOn(shared, 'sharingModels').mockReturnValue(sharing),
        spyOn(shared, 'modelsConnected').mockResolvedValue(connected),
        spyOn(models, 'aiModel').mockReturnValue({
          maxRetries: 0,
          model: new MockLanguageModelV4({
            doStream: async () => {
              if (!streaming) throw error
              return {
                stream: new ReadableStream<LanguageModelV4StreamPart>({
                  start(answer) {
                    answer.enqueue({ type: 'stream-start', warnings: [] })
                    setTimeout(() => answer.error(error), 1)
                  },
                }),
              }
            },
          }),
        }),
      ]
      try {
        const { status, summary } = await runAssignment({ store, id: work.id, now, trigger: 'scheduled' })
        const { sky } = (await store.get(work.id))!
        outcomes[name] = [status, summary.includes('temporarily unavailable'), Boolean(sky?.error)]
      } finally {
        for (const mock of mocks) mock.mockRestore()
      }
    })
  const continues = ['interrupted', true, false]
  const asks = ['failed', false, true]
  assert({
    given: 'the ways a model request can end without an answer',
    should: 'ask the owner only when waiting would not help',
    actual: outcomes,
    expected: {
      'the shared connection went away': continues,
      'restart between successful attempts': continues,
      'reconnected before handling the missing key': continues,
      'unrelated error during restart': asks,
      'local-only checkpoint': asks,
      'completed with an error': asks,
      'the answer broke off': continues,
      'the provider had no room': continues,
      'still away at the next check': continues,
      'reconnected while retrying an interruption': continues,
      'the provider refused': asks,
      'the agent has no model at all': asks,
      'away, after a failure': asks,
    },
  })
})

/** An assignment whose terminal job loses its model after it has started. `scan` is a project check some minutes later. */
async function outage(
  check: (trial: {
    scan: (minutes: number, trigger?: AssignmentRun['trigger']) => Promise<string>
    model: { back: boolean | Error; asked: number }
    connection: { sharing: boolean; connected: boolean }
    /** The terminal job of every attempt so far. The first `lost` of them lose their model. */
    jobs: string[] & { lost?: number }
    notice: () => Promise<string | undefined>
    attempts: () => Promise<number>
    /** What the owner reads, and the owner's Retry button. */
    summary: () => Promise<string>
    retry: () => Promise<unknown>
  }) => Promise<void>,
  sharing = false,
) {
  await fixture(async (store, work) => {
    const away = new APICallError({ url: '', requestBodyValues: {}, message: 'Cannot connect.', isRetryable: true })
    const model = { back: false as boolean | Error, asked: 0 }
    const connection = { sharing, connected: sharing }
    const jobs: string[] & { lost?: number } = []
    let turns = 0
    const answers = new MockLanguageModelV4({
      doGenerate: async () => {
        model.asked++
        if (model.back !== true) throw model.back || away
        return {
          content: [{ type: 'text', text: 'OK' }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        }
      },
      doStream: async () =>
        turns++ % 2 === 0
          ? step('a' + turns, 'delegate_to_terminal_agent', mission)
          : step('b' + turns, 'ask_owner', decision),
    })
    const mocks = [
      spyOn(terminal, 'terminalGuest').mockReturnValue(true),
      spyOn(shared, 'sharingModels').mockImplementation(() => connection.sharing),
      spyOn(shared, 'modelsConnected').mockImplementation(async () => connection.connected),
      spyOn(models, 'aiModel').mockReturnValue({ maxRetries: 0, model: answers }),
      spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (...args) => {
        jobs.push(args[3]!)
        if (jobs.length > (jobs.lost ?? 1)) return done
        turns = 0
        throw Object.assign(new Error('Pi could not finish.'), { isRetryable: true })
      }),
    ]
    const at = (minutes: number) =>
      new PlainDateTime(now)
        .addHours(minutes / 60)
        .normalize()
        .toString()
    const owner = guestAssignments({
      store,
      now: () => now,
      identityTime: () => now,
      planDay: async (key) => (await store.get(key))!,
    })
    const details = async () => (await owner.details(work.id))!
    try {
      await check({
        scan: async (minutes, trigger = 'scheduled') =>
          (await runAssignment({ store, id: work.id, now: at(minutes), trigger })).status,
        model,
        connection,
        jobs,
        notice: async () => (await store.get(work.id))!.sky?.error,
        attempts: async () => (await store.runs(work)).length,
        summary: async () => (await details()).summary,
        retry: async () =>
          owner.submit('atlas', { action: 'retry', id: work.id, revision: (await details()).revision }),
      })
    } finally {
      for (const mock of mocks) mock.mockRestore()
    }
  })
}

test('An assignment waits out an outage without using up its attempts, and then continues the same job', async () => {
  await outage(async ({ scan, model, jobs, notice, attempts, summary }) => {
    const first = [await scan(0), await summary()]
    const asked: number[] = []
    for (const minutes of [5, 6, 10, 15, 20, 40, 60]) {
      await scan(minutes)
      asked.push(model.asked)
    }
    const early = await notice()
    const waiting = [await scan(80), await scan(100), await scan(140), await scan(200)]
    const late = [(await notice()) === (await summary()), await summary()]
    const during = [model.asked, await attempts(), jobs.length]
    model.back = true
    jobs.lost = 2
    const last = [await scan(230), await scan(260), await notice(), await scan(265)]
    assert({
      given: 'a terminal job that loses its model for hours, and once more after it came back',
      should: 'ask less and less often whether one answers, tell the owner after an hour, and need no Retry',
      actual: {
        first,
        asked,
        early,
        waiting,
        late: [late[0], String(late[1]).split('.')[0]],
        during,
        last,
        attempts: await attempts(),
        sameJob: jobs.length === 3 && new Set(jobs).size === 1,
        notice: await notice(),
      },
      expected: {
        first: [
          'interrupted',
          'The model was temporarily unavailable during this attempt. Sky continues once it answers again.',
        ],
        asked: [1, 1, 2, 2, 3, 4, 4],
        early: undefined,
        waiting: ['nothing', 'nothing', 'nothing', 'nothing'],
        late: [true, 'No model has answered this agent for over an hour'],
        during: [7, 1, 1],
        last: ['nothing', 'interrupted', undefined, 'completed'],
        attempts: 3,
        sameJob: true,
        notice: undefined,
      },
    })
  })
})

test('Waiting for the owner’s Sky costs no request, and Retry never waits', async () => {
  const outcomes: Record<string, unknown> = {}
  await outage(async ({ scan, model, connection, jobs, notice }) => {
    connection.connected = false
    const scans = [await scan(0), await scan(5), await scan(10), await scan(65)]
    const asked = model.asked
    const told = Boolean(await notice())
    connection.connected = model.back = true
    outcomes['the shared connection is gone'] = [scans, asked, told, await scan(70), model.asked, jobs.length]
  }, true)
  await outage(async ({ scan, model, jobs, retry }) => {
    const waiting = [await scan(0), await scan(70)]
    await retry()
    outcomes['Retry during the outage'] = [waiting, await scan(71, 'context'), model.asked, jobs.length]
  })
  await outage(async ({ scan, model, jobs }) => {
    outcomes['a run by hand'] = [await scan(0), await scan(5, 'manual'), model.asked, jobs.length]
  })
  await outage(async ({ scan, model, jobs }) => {
    model.back = new APICallError({ url: '', requestBodyValues: {}, message: 'No access.', isRetryable: false })
    outcomes['the model refuses'] = [await scan(0), await scan(5), model.asked, jobs.length]
  })
  assert({
    given: 'an outage of the shared connection, a Retry, and a model that answers with a refusal',
    should: 'check the connection alone, start at once, and leave the refusal to the next attempt',
    actual: outcomes,
    expected: {
      'the shared connection is gone': [['interrupted', 'nothing', 'nothing', 'nothing'], 0, true, 'completed', 1, 2],
      'Retry during the outage': [['interrupted', 'nothing'], 'completed', 1, 2],
      'a run by hand': ['interrupted', 'completed', 0, 2],
      'the model refuses': ['interrupted', 'completed', 1, 2],
    },
  })
})

test('Heartbeat work uses the supervisor and can research shared facts without terminal permission', async () => {
  await fixture(async (store, work) => {
    const source = { id: 'shared-atlas', title: 'Atlas', version: '1', content: 'Review the launch.', truncated: false }
    const date = { ...source, id: 'shared-schedule', content: 'Scheduled for Friday.' }
    const queries: string[] = []
    store.sharedSources = async (query) => {
      queries.push(query)
      return query === 'launch schedule' ? [date] : [source]
    }
    await store.put(
      {
        ...work,
        assignment: { ...work.assignment!, initiativeSource: source.id },
      },
      work.revision,
    )
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', 'ai_research', { query: 'launch schedule' }),
        step('b', 'read_artifact', { id: date.id }),
        step('c', 'finish_assignment', { summary: 'Found date.', draft: date.content }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      const result = await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async () => ({
          satisfied: true,
          rationale: 'Both supplied records match.',
          artifactEvidence: [date.content],
          sourceEvidence: [source, date].map((s) => ({ sourceId: s.id, quote: s.content })),
          missingInputs: [],
          requiresExternalResult: false,
        }),
      })
      const task = (await store.get(work.id))!.activities[0]
      const tools = (model.doStreamCalls[0].tools ?? []).map((tool) => tool.name)
      assert({
        given: 'a shared document triggers an assigned review with another authorized source',
        should: 'search, recheck fresh evidence and await owner review without exposing terminal or delivery tools',
        actual: [
          result.status,
          queries.filter((q) => q === 'launch schedule').length,
          tools.includes('delegate_to_terminal_agent'),
          tools.includes('install_packages'),
          tools.includes('send_email'),
          tools.includes('save_note'),
          tools.includes('workspace'),
          tools.includes('read_app'),
          task.state,
          task.actionVerification?.outcome,
        ],
        expected: ['completed', 2, false, false, false, false, false, false, 'waiting', 'accepted'],
      })
    } finally {
      select.mockRestore()
      guest.mockRestore()
    }
  })
})

test('A blocked mission permits independent checks but cannot be silently accepted by an optimistic checker', async () => {
  await fixture(async (store, work) => {
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', 'delegate_to_terminal_agent', mission),
        step('b', 'finish_assignment', { summary: 'All done.', draft: 'Finished.' }),
        step('c', 'delegate_to_terminal_agent', followUp),
        step('d', 'ask_owner', {
          ...blocked,
          summary: 'Blocked.',
          draft: '',
          question: 'Can you supply the missing input?',
        }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const run = spyOn(terminal, 'delegateToTerminalAgent').mockResolvedValue({
      ...done,
      outcome: 'blocked',
      report: 'No access.',
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async () => ({
          satisfied: true,
          rationale: 'Fine.',
          artifactEvidence: ['Finished.'],
          sourceEvidence: [{ sourceId: 'terminal-1', quote: 'No access.' }],
          missingInputs: [],
          requiresExternalResult: false,
        }),
      })
      const saved = (await store.get(work.id))!
      assert({
        given: 'a restriction, an optimistic assessment and another requested mission',
        should: 'withhold completion, respect the restriction and pause for the owner',
        actual: [run.mock.calls.length, saved.artifacts.length, saved.activities[0].waitingFor],
        expected: [2, 0, 'Can you supply the missing input?'],
      })
    } finally {
      select.mockRestore()
      run.mockRestore()
      guest.mockRestore()
    }
  })
})

test('A new attempt renews the mission budget and keeps evidence across rephrased retries', async () => {
  await fixture(async (store, work, grant) => {
    let calls = 0
    const worker = () =>
      assignmentTerminal(store, work, grant, async () => {
        calls++
        return done
      })
    const signal = new AbortController().signal
    await worker().delegate(mission, signal)
    await worker().delegate({ objective: mission.objective.toUpperCase(), context: 'Try again' }, signal)
    for (let n = 2; n <= 4; n++) await worker().delegate({ objective: 'Check batch ' + n }, signal)
    const next = await worker()
      .delegate(followUp, signal)
      .catch((error: Error) => error.message)
    assert({
      given: 'a duplicate objective and four completed missions across restarts',
      should: 'avoid replay and accept a fifth distinct mission on the next attempt',
      actual: [calls, next],
      expected: [5, done],
    })
  })
})

test('Partial results are retained across attempts while the current attempt stays bounded', async () => {
  await fixture(async (store, work, grant) => {
    let calls = 0
    const worker = () =>
      assignmentTerminal(store, work, grant, async () => {
        calls++
        return { ...done, outcome: 'partial', outstanding: ['No additional records available.'] }
      })
    const signal = new AbortController().signal
    await worker().delegate(mission, signal)
    await worker().delegate(followUp, signal)
    const current = worker()
    for (let n = 0; n < 4; n++) await current.delegate({ objective: 'Inspect another entry ' + n }, signal)
    const reason = await current
      .delegate({ objective: 'Exceed the per-attempt budget' }, signal)
      .catch((e: Error) => e.message)
    assert({
      given: 'two incomplete missions from previous attempts and four new objectives',
      should: 'allow independent work, keep every result and stop at the attempt limit',
      actual: [calls, current.evidence().length, String(reason).includes('terminal budget')],
      expected: [6, 6, true],
    })
  })
})

const catalogProfile = 'Review the catalog.'
const workDetails = (store: AssignmentStore, id: string) =>
  guestAssignments({
    store,
    now: () => now,
    planDay: async (key) => (await store.get(key))!,
  }).details(id)

test('Verified completion is distinct from owner approval and binds the exact artifact', async () => {
  for (const [autoComplete, requiresOwnerReview, status] of [
    [true, false, 'completed'],
    [true, true, 'review'],
    [true, undefined, 'review'],
    [false, false, 'review'],
  ] as const) {
    await withAssignment(
      'Check compatibility.',
      async (store, id) => {
        const run = await runAssignment({
          store,
          id,
          now,
          trigger: 'scheduled',
          draft: async () => ({ draft: report, summary: 'Checked compatibility.', question: '' }),
          verifyAction: async () => ({
            satisfied: true,
            rationale: 'Found the heading.',
            artifactEvidence: [report],
            sourceEvidence: [],
            requiresExternalResult: false,
            missingInputs: [],
            requiresOwnerReview,
          }),
        })
        const project = (await store.get(id))!
        const details = await workDetails(store, id)
        assert({
          given: 'a verified result with final review determined by the brief and the independent checker',
          should: 'complete only with explicit policy and verification, without inventing an owner approval',
          actual: [run.status, project.sky!.mode, project.state, details?.status, project.assignment?.approvedDigest],
          expected: ['completed', 'drive', status === 'completed' ? 'completed' : 'active', status, undefined],
        })
        if (status === 'completed') {
          const file = await store.resolveFile(project.artifacts[0].path)
          await writeFile(file, (await readFile(file, 'utf8')).replace(report, 'Changed after verification.'))
          assert({
            given: 'a changed result',
            should: 'require review again',
            actual: (await workDetails(store, id))?.status,
            expected: 'review',
          })
        }
      },
      undefined,
      catalogProfile,
      { workPolicy: { autoComplete } },
    )
  }
})

test('Every tool offered to a managed assignment has an object schema', async () => {
  const model = new MockLanguageModelV4({
    doStream: [step('a', 'save_progress', { summary: 'Checked one item.', notes: 'Check the next item.' })],
  })
  const lock = spyOn(activity, 'betweenUpdates').mockImplementation(async (run) => run())
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  const unexpected = async () => {
    throw new Error('Unexpected external request.')
  }
  const external = [
    spyOn(broker, 'requestBroker').mockImplementation(unexpected),
    spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(unexpected),
    spyOn(terminal, 'installPackages').mockImplementation(unexpected),
  ]
  try {
    await withAssignment(
      'Review the catalog.',
      async (store, id) => {
        const { status } = await runAssignment({ store, id, now, trigger: 'scheduled', verifyAction: unexpected })
        const offered = (model.doStreamCalls[0]?.tools ?? []).filter((item) => item.type === 'function')
        assert({
          given: 'the first model request of an assignment that buys nothing',
          should: 'include purchasing and give every input schema an object root, which providers require',
          actual: {
            status,
            requests: external.map((spy) => spy.mock.calls.length),
            purchasing: offered.some((item) => item.name === 'buy_item'),
            invalid: offered
              .filter(({ inputSchema: root }) => root.type !== 'object' || root.oneOf || root.anyOf || root.allOf)
              .map((item) => item.name),
          },
          expected: { status: 'completed', requests: [0, 0, 0], purchasing: true, invalid: [] },
        })
      },
      undefined,
      catalogProfile,
    )
  } finally {
    for (const spy of external) spy.mockRestore()
    select.mockRestore()
    guest.mockRestore()
    lock.mockRestore()
  }
})

test('A denied lookup and an order awaiting approval leave the next item runnable', async () => {
  const listing = {
    action: 'buy',
    product: 'Desk lamp',
    url: 'https://example.org/desk-lamp',
    seller: 'Example',
    itemCents: 2400,
  }
  const orderRef = 'order-atlas'
  const read = { op: 'folder.mkdir', folder: 'ed23ff46-8a72-44ed-a921-149c5752fa6e', path: 'Checked' }
  const model = new MockLanguageModelV4({
    doStream: [
      step('a', 'delegate_to_terminal_agent', { objective: 'Verify a lamp listing.' }),
      step('b', 'delegate_to_terminal_agent', { objective: 'Verify an independent lamp listing.' }),
      step('c', 'buy_item', { request: { action: 'limits' } }),
      step('d', 'buy_item', { request: listing }),
      step('e', 'linked_folders', { request: read }),
      step('f', 'finish_assignment', { draft: report, summary: 'Premature completion.' }),
      step('g', 'save_progress', {
        summary: 'Lamp proposed. Checking another item.',
        notes: 'Check the second item and the order status.',
      }),
      step('h', 'buy_item', { request: { ...listing, requestId: 'different-key' } }),
      step('i', 'save_progress', {
        summary: 'All items checked. Awaiting the order.',
        notes: 'Verify the order.',
        waitForAction: orderRef,
      }),
      step('j', 'finish_assignment', { draft: report, summary: 'Checked the catalog.' }),
    ],
  })
  const lock = spyOn(activity, 'betweenUpdates').mockImplementation(async (run) => run())
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  const delegate = spyOn(terminal, 'delegateToTerminalAgent')
    .mockResolvedValueOnce({ ...done, outcome: 'blocked', report: 'Unavailable.' })
    .mockResolvedValue(done)
  let confirmed = false
  const requests = spyOn(broker, 'requestBroker').mockImplementation(async (request) => {
    const { op } = request as { op: string }
    if (op === 'purchasing.capabilities') return { ok: true, message: 'Available.', capabilities: { canAutoBuy: true } }
    if (op === 'purchasing.propose')
      return { ok: true, state: 'proposed', reference: orderRef, message: 'Awaiting review.' }
    if (op === 'purchasing.status')
      return {
        ok: true,
        state: confirmed ? 'confirmed' : 'proposed',
        reference: orderRef,
        message: confirmed ? 'Order confirmed.' : 'Waiting.',
      }
    if (op === 'folder.mkdir') return { ok: true, message: 'Created.' }
    throw new Error('Unexpected action ' + op)
  })
  try {
    await withAssignment(
      'Review all items. Request approval before buying a lamp.',
      async (store, id) => {
        const run = () =>
          runAssignment({
            store,
            id,
            now,
            trigger: 'scheduled',
            verifyAction: async () => ({
              satisfied: true,
              rationale: 'Checked the results.',
              resolvedMissions: [{ id: 'terminal-1', by: 'terminal-2', quote: report }],
              artifactEvidence: [report],
              sourceEvidence: [
                { sourceId: 'terminal-1', quote: 'Unavailable.' },
                { sourceId: 'terminal-2', quote: report },
                { sourceId: 'action-history', quote: orderRef },
              ],
              requiresExternalResult: false,
              requiresOwnerReview: false,
              missingInputs: [],
            }),
          })
        const first = await run()
        const checkpoint = (await store.get(id))!
        const second = await run()
        const waiting = await run()
        const attempts = (await store.runs((await store.get(id))!)).length
        confirmed = true
        await run()
        const final = (await store.get(id))!
        assert({
          given:
            'a blocked site, a second lookup, an optimistic verifier, an order pending review and a retried purchase',
          should:
            'request review once, continue the folder work and resume immediately, then verify confirmation separately',
          actual: [
            first.status,
            checkpoint.state,
            checkpoint.artifacts.length,
            checkpoint.assignment?.progress?.summary,
            second.status,
            waiting.status,
            attempts,
            final.state,
            delegate.mock.calls.length,
            requests.mock.calls.map(([op]) => (op as { op: string }).op),
          ],
          expected: [
            'completed',
            'active',
            0,
            'Lamp proposed. Checking another item.',
            'completed',
            'nothing',
            2,
            'completed',
            2,
            ['purchasing.capabilities', 'purchasing.propose', 'folder.mkdir', 'purchasing.status', 'purchasing.status'],
          ],
        })
      },
      undefined,
      catalogProfile,
    )
  } finally {
    requests.mockRestore()
    delegate.mockRestore()
    select.mockRestore()
    guest.mockRestore()
    lock.mockRestore()
  }
})

test('Autonomous missions renew at attempt boundaries without replaying denied or completed objectives', async () => {
  await withAssignment(
    'Verify catalog.',
    async (store, id) => {
      const work = (await store.get(id))!
      const grant = await store.getGrant(id)
      const calls: string[] = []
      const start = () =>
        assignmentTerminal(
          store,
          work,
          grant.revision,
          async (input) => {
            calls.push(input.objective)
            return { ...done, outcome: input.objective === mission.objective ? 'blocked' : 'completed' }
          },
          false,
          1,
        )
      const signal = AbortSignal.timeout(5000)
      const first = start()
      await first.delegate(mission, signal)
      const exhausted = first.remaining()
      const second = start()
      const previous = await second.delegate(mission, signal)
      const before = second.remaining()
      await second.delegate(followUp, signal)
      assert({
        given: 'a one-mission budget and a recorded refusal',
        should: 'continue other work while preserving the refusal',
        actual: [exhausted, before, previous.outcome, calls, second.evidence().map((e) => e.id)],
        expected: [0, 1, 'blocked', [mission.objective, followUp.objective], ['terminal-1', 'terminal-2']],
      })
    },
    undefined,
    catalogProfile,
  )
})

test('An interrupted external effect is never replayed on restart', async () => {
  await withAssignment(
    'Notify the delegated account.',
    async (store, id) => {
      const work = (await store.get(id))!
      let attempts = 0
      const session = () =>
        assignmentActions(store, work, async () => {
          attempts++
          throw new Error('Lost acknowledgement')
        })
      const send = {
        op: 'send' as const,
        account: 'ed23ff46-8a72-44ed-a921-149c5752fa6e',
        target: 'C0123456',
        text: 'Message body',
      }
      const signal = AbortSignal.timeout(5000)
      await session()
        .request(send, signal)
        .catch(() => {})
      const retry = await session().request({ ...send, requireReview: true }, signal)
      const saved = await readFile(join(store.stateDir, id + '.actions.json'), 'utf8')
      assert({
        given: 'a lost acknowledgement after dispatch',
        should: 'preserve the reservation without storing the message body',
        actual: [attempts, retry.ok, retry.state, saved.includes(send.text)],
        expected: [1, false, 'unconfirmed', false],
      })
    },
    undefined,
    catalogProfile,
  )
})

test('Earlier review cards stay answerable across checkpoints and verified completion', async () => {
  await withAssignment(
    'Review the product catalog.',
    async (store, id) => {
      const owner = guestAssignments({
        store,
        now: () => now,
        planDay: async (key) => (await store.get(key))!,
      })
      const post = async (index: number, published: string) => {
        const summary = 'Checked group ' + index
        const draft =
          '| Product | Seller | Photo |\n|---|---|---|\n| Lamp ' + index + ' | Example | Lamp-' + index + '.png |'
        await runAssignment({
          store,
          id,
          now,
          reportTime: () => published,
          trigger: 'manual',
          draft: async () => ({
            summary,
            draft,
            question: 'Which products should I research further?',
            progress: { notes: summary },
          }),
        })
        return (await owner.details(id))!
      }
      const first = await post(1, '2025-06-01 12:01')
      const repeated = await post(1, '2025-06-01 12:03')
      const second = await post(2, '2025-06-01 12:04')
      assert({
        given: 'a card repeated on a retry, then a new question',
        should: 'retain the original request time until the next distinct card',
        actual: [first.requestAtUTC, repeated.requestAtUTC, second.requestAtUTC],
        expected: ['2025-06-01 12:01', '2025-06-01 12:01', '2025-06-01 12:04'],
      })
      await runAssignment({
        store,
        id,
        now,
        trigger: 'manual',
        draft: async () => ({ summary: 'Reviewed both.', draft: 'Checked two lamps.', question: '' }),
        verifyAction: async () => ({
          satisfied: true,
          rationale: 'Reviewed both.',
          artifactEvidence: ['Checked two lamps.'],
          sourceEvidence: [],
          missingInputs: [],
          requiresExternalResult: false,
          requiresOwnerReview: false,
        }),
      })
      const complete = (await owner.details(id, first.steeringRevision))!
      const answer = {
        action: 'choose' as const,
        id,
        revision: first.steeringRevision!,
        choice: 'research' as const,
        index: 0,
      }
      const result = (await owner.submit('atlas', answer)).selected!
      const stale = await owner.submit('atlas', answer).then(
        () => false,
        () => true,
      )
      assert({
        given: 'two updates followed by completion and a late decision on the first card',
        should: 'reopen only that work and preserve the other invitation',
        actual: [
          first.steeringRevision === repeated.steeringRevision,
          complete.status,
          complete.products?.[0]?.name,
          complete.invitations?.length,
          result.status,
          result.steeringRevision === second.steeringRevision,
          result.products?.[0]?.name,
          stale,
        ],
        expected: [true, 'completed', 'Lamp 1', 2, 'queued', true, 'Lamp 2', true],
      })
    },
    undefined,
    catalogProfile,
  )
})

test('The next attempt reads current settings without changing the project grant', async () => {
  await withAssignment('Check the catalog.', async (store, id) => {
    const owner = guestAssignments({
      store,
      now: () => now,
      planDay: async (key) => (await store.get(key))!,
    })
    const before = (await owner.details(id))!
    const grant = await store.getGrant(id)
    const policy = { ...defaultWorkPolicy, checkFirst: true, autoComplete: false }
    await writeFile(
      store.agentConfigFile!,
      JSON.stringify({ agent: { name: 'Atlas', role: 'Catalog', workPolicy: policy } }),
    )
    const after = (await owner.details(id))!
    assert({
      given: 'changed review preferences after acceptance',
      should: 'apply the review choice without restarting or modifying the existing grant',
      actual: [before.policy, after.policy, after.status, after.awaitingGoAhead, (await store.getGrant(id)).revision],
      expected: [defaultWorkPolicy, policy, 'queued', undefined, grant.revision],
    })
  })
})

test('A wait on one action observes the other outstanding references and does not stop a ready to-do', async () => {
  await withAssignment(
    'Review both lamps.',
    async (store, id) => {
      const work = (await store.get(id))!
      const queried: string[] = []
      const actions = assignmentActions(store, work, async (input) => {
        const op = input as { op: string; orderRef?: string; listing?: { product: string } }
        if (op.orderRef) queried.push(op.orderRef)
        return {
          ok: true,
          state: op.orderRef === 'Second' ? 'confirmed' : 'proposed',
          reference: op.orderRef ?? op.listing?.product,
          message: 'Updated.',
        }
      })
      const signal = AbortSignal.timeout(5000)
      for (const product of ['First', 'Second'])
        await actions.purchase(
          {
            action: 'buy',
            url: 'https://example.org/' + product,
            product,
            seller: 'Example',
            currency: 'USD',
            itemCents: 100,
            quantity: 1,
          },
          signal,
        )
      const waiting = await actions.stillWaiting('First', signal)
      const task = { title: 'Inspect next item', done: false }
      await runAssignment({
        store,
        id,
        now,
        trigger: 'manual',
        draft: async () => ({
          summary: 'First item needs help.',
          question: 'Choose a finish?',
          draft: 'First item.',
          todos: [task],
        }),
      })
      const active = await store.get(id)
      await runAssignment({
        store,
        id,
        now,
        trigger: 'manual',
        draft: async () => ({
          summary: 'First pending.',
          question: '',
          draft: '',
          progress: { notes: 'Review the second lamp.', waitForAction: 'First', resumeInMinutes: 60 },
        }),
      })
      const next = await store.get(id)
      assert({
        given: 'the second action cleared and one question still needs an answer',
        should: 'resume, retain the question and avoid a project-wide delay',
        actual: [
          waiting,
          queried,
          active?.activities[0].state,
          (await workDetails(store, id))?.preview?.question,
          next?.assignment?.progress?.waitForAction,
          next?.assignment?.progress?.resumeAt,
        ],
        expected: [false, ['First', 'Second'], 'ready', 'Choose a finish?', undefined, now],
      })
    },
    undefined,
    catalogProfile,
  )
})

test('Autonomous terminal journal persists prior mission reports across revise while scoping dedup to each revision', async () => {
  await withAssignment(
    'Check the Atlas build and verify compatibility.',
    async (store, id) => {
      const initial = (await store.get(id))!
      const grant = (await store.getGrant(id)).revision
      const signal = AbortSignal.timeout(5000)
      let calls = 0
      const harness = async () => ({ ...done, report: 'Result #' + ++calls })

      const beforeRevise = assignmentTerminal(store, initial, grant, harness, false, 4)
      const first = await beforeRevise.delegate(mission, signal)
      const cachedSameRev = await beforeRevise.delegate(mission, signal)

      // Owner answers ask_owner via revise.
      const revised = await store.put(
        {
          ...initial,
          history: [
            ...initial.history,
            { id: 'rev-1', actor: 'human', kind: 'revise', at: now, summary: 'Recheck with the v2 flag.' },
          ],
        },
        initial.revision,
      )
      const afterRevise = assignmentTerminal(store, revised, grant, harness, false, 4)
      const recoveredCount = (await afterRevise.recover()).missions.length
      const preservedIds = afterRevise.evidence(true).map((e) => e.id)
      const checks = assignmentChecks({
        work: revised,
        activity: revised.activities[0],
        grant: await store.getGrant(id),
        now,
        runId: 'test',
        signal,
        terminal: afterRevise,
        shared: [],
        artifacts: [],
        search: async () => [],
        assess: async () => {
          throw new Error('Unused')
        },
      })
      const readablePrior = checks.read('terminal-1')?.content
      const rechecked = await afterRevise.delegate(mission, signal)
      const cachedNewRev = await afterRevise.delegate(mission, signal)
      const finalIds = afterRevise.evidence(true).map((e) => e.id)

      assert({
        given: 'an autonomous assignment revised by the owner after an earlier mission',
        should:
          'keep terminal-1 readable across revise while allowing the same objective to re-run once under the new revision',
        actual: [
          first.report,
          cachedSameRev.report,
          recoveredCount,
          preservedIds,
          Boolean(readablePrior?.includes('Result #1')),
          rechecked.report,
          cachedNewRev.report,
          finalIds,
          calls,
        ],
        expected: [
          'Result #1',
          'Result #1',
          1,
          ['terminal-1'],
          true,
          'Result #2',
          'Result #2',
          ['terminal-1', 'terminal-2'],
          2,
        ],
      })
    },
    undefined,
    catalogProfile,
  )
})

test('Live Pi progress callbacks update run.summary cleanly without disrupting commit', async () => {
  await fixture(async (store, work, grant) => {
    const statuses: string[] = []
    const worker = assignmentTerminal(
      store,
      work,
      grant,
      async (_mission, _signal, progress) => {
        progress?.('Pi · 1 · bash')
        progress?.('Pi · 2 · read_public_page')
        return done
      },
      false,
      4,
      (status) => statuses.push(status),
    )
    const signal = AbortSignal.timeout(5000)
    await worker.delegate(mission, signal)
    await worker.delegate(followUp, signal)
    assert({
      given: 'a terminal harness emitting Pi progress events across two missions',
      should: 'forward formatted mission-numbered progress statuses to onProgress',
      actual: statuses,
      expected: [
        'Mission 1/4 · Pi · 1 · bash',
        'Mission 1/4 · Pi · 2 · read_public_page',
        'Mission 2/4 · Pi · 1 · bash',
        'Mission 2/4 · Pi · 2 · read_public_page',
      ],
    })
  })

  await fixture(async (store, work) => {
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', 'delegate_to_terminal_agent', mission),
        step('b', 'finish_assignment', { summary: 'Done.', draft: report }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    let observedSummary: string | undefined
    const run = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (_req, _sig, progress) => {
      progress?.('Pi · 1 · bash')
      progress?.('Pi · 2 · read')
      // Give the async putRun write a moment to persist before finishing.
      for (let i = 0; i < 20; i++) {
        const current = (await store.runs(work))[0]
        if (current?.summary.includes('Pi · 1 · bash')) {
          observedSummary = current.summary
          break
        }
        await Bun.sleep(10)
      }
      return done
    })
    try {
      const result = await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async () => ({
          satisfied: true,
          rationale: 'Verified.',
          artifactEvidence: [report],
          sourceEvidence: [{ sourceId: 'terminal-1', quote: report }],
          missingInputs: [],
          requiresExternalResult: false,
        }),
      })
      assert({
        given: 'a running terminal mission emitting back-to-back Pi tool updates',
        should: 'persist the throttled Pi status on the active run and still commit cleanly',
        actual: [result.status, observedSummary],
        expected: ['completed', 'Mission 1/4 · Pi · 1 · bash'],
      })
    } finally {
      run.mockRestore()
      select.mockRestore()
      guest.mockRestore()
    }
  })
})

test('Dual tool calls preserve tool #1 answer and transient read-only tool errors return to the model without aborting', async () => {
  // 1. Model emits finish_assignment + read_artifact in a single step: tool #1's verified answer survives.
  await fixture(async (store, work) => {
    const model = new MockLanguageModelV4({
      doStream: [
        multiStep([
          { id: 'finish', toolName: 'finish_assignment', input: { summary: 'Done.', draft: report } },
          { id: 'extra', toolName: 'read_artifact', input: { id: 'brief' } },
        ]),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      const result = await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async () => ({
          satisfied: true,
          rationale: 'Verified.',
          artifactEvidence: [report],
          sourceEvidence: [],
          missingInputs: [],
          requiresExternalResult: false,
        }),
      })
      const saved = (await store.get(work.id))!
      assert({
        given: 'a model step emitting finish_assignment alongside a rejected second tool call',
        should: 'keep the verified answer from tool #1 instead of wiping it',
        actual: [result.status, saved.artifacts.length, saved.activities[0].actionVerification?.outcome],
        expected: ['completed', 1, 'accepted'],
      })
    } finally {
      select.mockRestore()
      guest.mockRestore()
    }
  })

  // 2. Transient read-only tool error returns { error } to the model so the next step recovers;
  //    a mutating tool error still hard-aborts the turn.
  await fixture(async (store, work) => {
    let searches = 0
    store.sharedSources = async (query) => {
      if (query === 'flaky query' && ++searches === 1) throw new Error('Transient read failure')
      return []
    }
    const model = new MockLanguageModelV4({
      doStream: [
        step('read-err', 'ai_research', { query: 'flaky query' }),
        step('done', 'finish_assignment', { summary: 'Recovered.', draft: report }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      const result = await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async () => ({
          satisfied: true,
          rationale: 'Verified.',
          artifactEvidence: [report],
          sourceEvidence: [],
          missingInputs: [],
          requiresExternalResult: false,
        }),
      })
      const secondPrompt = JSON.stringify(model.doStreamCalls[1]?.prompt)
      assert({
        given: 'ai_research throwing a transient error on step 1',
        should: 'return the error to the model and allow recovery on step 2',
        actual: [result.status, searches, secondPrompt.includes('Transient read failure')],
        expected: ['completed', 1, true],
      })
    } finally {
      select.mockRestore()
      guest.mockRestore()
    }
  })

  // 3. A mutating/external tool throwing an error still hard-aborts the turn so unknown effects never retry.
  await fixture(async (store, work) => {
    const model = new MockLanguageModelV4({
      doStream: [
        step('mutate-err', 'delegate_to_terminal_agent', mission),
        step('should-not-run', 'finish_assignment', { summary: 'Ignored.', draft: report }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    const delegate = spyOn(terminal, 'delegateToTerminalAgent').mockRejectedValue(new Error('Fatal terminal error'))
    try {
      const result = await runAssignment({
        store,
        id: work.id,
        now,
        trigger: 'context',
      })
      assert({
        given: 'delegate_to_terminal_agent throwing an error',
        should: 'abort the turn immediately without letting the model continue to step 2',
        actual: [result.status, model.doStreamCalls.length],
        expected: ['failed', 1],
      })
    } finally {
      delegate.mockRestore()
      select.mockRestore()
      guest.mockRestore()
    }
  })
})

test('A refused model input stops that mission and leaves unrelated items actionable', async () => {
  const model = new MockLanguageModelV4({
    doStream: [
      step('a', 'delegate_to_terminal_agent', mission),
      step('b', 'delegate_to_terminal_agent', mission),
      step('c', 'linked_folders', { request: { op: 'folders' } }),
      step('d', 'save_progress', { summary: 'Checked available folders.', notes: 'Review the independent item.' }),
    ],
  })
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const lock = spyOn(activity, 'betweenUpdates').mockImplementation(async (run) => run())
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  const refusal = failure('external_reference', 'messages[0].content[0].source.url')
  const delegate = spyOn(terminal, 'delegateToTerminalAgent').mockRejectedValue(new ModelRejection(refusal))
  const folders = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Available.', folders: [] })
  try {
    await withAssignment(
      mission.objective,
      async (store, id) => {
        const work = (await store.get(id))!
        updateAssignmentTodos(work, [{ title: 'Check available folders', done: false }])
        await store.put(work, work.revision)
        const result = await runAssignment({ store, id, now, trigger: 'scheduled' })
        const saved = (await store.get(id))!
        const journal = await assignmentTerminal(
          store,
          saved,
          (await store.getGrant(id)).revision,
          undefined,
          true,
          undefined,
        ).recover()
        assert({
          given: 'a relay rejection, a duplicate delegation and an independent read',
          should: 'tell the supervisor why, save the diagnostic, prevent repeated execution and record the read',
          actual: [
            delegate.mock.calls.length,
            folders.mock.calls.length,
            result.modelFailure,
            journal.missions[0]?.diagnostic,
            JSON.stringify(model.doStreamCalls[1]?.prompt).includes(refusal.field),
            saved.assignment?.progress?.summary,
          ],
          expected: [1, 1, refusal, refusal, true, 'Checked available folders.'],
        })
      },
      undefined,
      undefined,
    )
  } finally {
    folders.mockRestore()
    delegate.mockRestore()
    select.mockRestore()
    lock.mockRestore()
    guest.mockRestore()
  }
})

const gallery = { slug: 'gallery', brief: 'Review the new proofs.', checks: 'Skip a proof and reload.' }

async function previewGallery(mission: terminal.TerminalMission, source = 'export const proof = 1') {
  const { workspace, output } = JSON.parse(mission.context!)
  const dir = join(workspace, output)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'app.json'), JSON.stringify({ title: 'Gallery', files: ['server.ts'] }))
  await writeFile(join(dir, 'server.ts'), source)
  await writeFile(join(dir, 'test.ts'), 'export default async function check() {}')
  const { version } = await readServerBuild((name) => readFile(join(dir, name), 'utf8'))
  await writeFile(dir + '.preview', version)
  return { ...done, evidence: ['Preview ' + version], checks: ['Skipped a proof and reloaded.'] }
}

test('Resuming an interrupted app build through Work makes the verified preview publishable after another upgrade', async () => {
  await fixture(async (store, work, grant) => {
    const apps = createAppsStore(join(store.stateDir, 'apps'))
    const owner = { key: 'atlas', name: 'Atlas' }
    const workspace = assignmentWorkspace(dirname(store.agentConfigFile!), work.id, work.assignment!.requestHash)
    const review = (sha: string) => ({
      target: sha.repeat(40),
      app: gallery.slug,
      opportunity: 'Review proofs.',
      evidence: 'A preview is available.',
    })
    const jobsSeen: string[] = []
    const start = assignmentTerminal(store, work, grant, async (_mission, _signal, _report, job) => {
      jobsSeen.push(job!)
      throw new Error('Lost connection.')
    })
    const signal = AbortSignal.timeout(5000)
    const builder = appBuilder(apps, owner, work.id, workspace, undefined, [review('a')], start)
    await builder.build(gallery, (request, attempt) => start.delegate(request, signal, attempt)).catch(() => undefined)
    await store.putRun({
      id: 'interruption',
      workstreamId: work.id,
      status: 'interrupted',
      trigger: 'scheduled',
      started: now,
      sequence: 1,
      summary: 'Connection interrupted.',
      grantRevision: grant,
      artifactIds: [],
    })
    const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const run = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(
      async (request, _signal, _report, job) => {
        jobsSeen.push(job!)
        return previewGallery(request)
      },
    )
    const model = new MockLanguageModelV4({
      doStream: [
        step('resume', 'resume_terminal_mission', {}),
        step('later', 'save_progress', {
          summary: 'Verified a preview.',
          notes: 'Review the checks before publishing.',
        }),
        step('inspect', 'read_app', { slug: gallery.slug }),
        step('retry', 'build_app', gallery),
        step('publish', 'save_app', { slug: gallery.slug }),
        step('finish', 'save_progress', { summary: 'Published.', notes: 'Check the live gallery.' }),
      ],
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      await runAssignment({ store, id: work.id, now, trigger: 'manual' })
      const before = await builder.list()
      store.upgradeWakes = async () => [
        {
          slug: gallery.slug,
          workId: work.id,
          workspace: assignmentWorkspaceKey(work.id, work.assignment!.requestHash),
          improvement: review('b'),
          token: 'next',
          file: join(store.stateDir, 'upgrade'),
        },
      ]
      await runAssignment({ store, id: work.id, now: '2025-06-01 12:05', trigger: 'manual' })
      const journal = assignmentTerminal(store, (await store.get(work.id))!, grant)
      await journal.recover()
      const after = appBuilder(apps, owner, work.id, workspace, undefined, undefined, journal)
      const prompt = (index: number) =>
        JSON.stringify(model.doStreamCalls[index]?.prompt.filter((m) => m.role !== 'system'))
      assert({
        given: 'an interrupted build, a resumed mission and a fresh turn with new upgrade evidence',
        should: 'offer the preview, reuse the exact checked job, and publish only once on request',
        actual: [
          jobsSeen.length,
          !!jobsSeen[0] && jobsSeen[0] === jobsSeen[1],
          before.length,
          prompt(1).includes('readyForReview'),
          prompt(2).includes('reviewableApps') && prompt(2).includes(review('b').target),
          prompt(3).includes('readyForReview'),
          (await after.list()).map((app) => app.slug),
          await after.reviewableApps(),
          'error' in (await after.publish(gallery.slug)),
        ],
        expected: [2, true, 0, true, true, true, [gallery.slug], undefined, true],
      })
    } finally {
      managed.mockRestore()
      run.mockRestore()
      select.mockRestore()
    }
  })
})

test('A checked preview from before the upgrade survives an interrupted duplicate already in the journal', async () => {
  for (const tool of ['resume_terminal_mission', 'build_app']) {
    await fixture(async (store, work, grant) => {
      const apps = createAppsStore(join(store.stateDir, 'apps'))
      const owner = { key: 'atlas', name: 'Atlas' }
      const workspace = assignmentWorkspace(dirname(store.agentConfigFile!), work.id, work.assignment!.requestHash)
      const signal = AbortSignal.timeout(5000)
      const original = appBuilder(apps, owner, work.id, workspace)
      const journal = assignmentTerminal(store, work, grant, async (request) => {
        if (JSON.parse(request.context!).upgradeReview) throw new Error('Interrupted duplicate')
        return previewGallery(request)
      })
      // The earlier builder stored only the original mission, preview and terminal report.
      const oldBuild = (upgrade?: { target: string }) =>
        original.build(gallery, async (request) => {
          const { slug, brief, checks } = gallery
          const base = hash(JSON.stringify([null, undefined, []]))
          const key = hash(JSON.stringify(['server', slug, brief, checks, base, ...(upgrade ? [upgrade] : [])])).slice(
            0,
            16,
          )
          const context = JSON.parse(request.context!)
          const output = 'app-' + slug + '-' + key
          return journal.delegate(
            {
              ...request,
              objective: 'Build and test Sky server app ' + slug + ' (' + key + '). ' + brief,
              context: JSON.stringify({
                ...context,
                output,
                upgradeReview: upgrade,
                preview: context.preview.replace(context.output, output),
              }),
            },
            signal,
          )
        })
      await oldBuild()
      await oldBuild({ target: 'b'.repeat(40) }).catch(() => undefined)
      const restored = assignmentTerminal(store, work, grant, undefined, true)
      await restored.recover()
      const fresh = appBuilder(apps, owner, work.id, workspace, undefined, undefined, restored)
      const unexpected = async () => {
        throw new Error('Unexpected extra build')
      }
      const recovered =
        tool === 'build_app'
          ? await fresh.build(gallery, unexpected)
          : await fresh.resume(restored.pending()!, unexpected)
      const reopened = assignmentTerminal(store, work, grant)
      await reopened.recover()
      const after = appBuilder(apps, owner, work.id, workspace, undefined, undefined, reopened)
      assert({
        given: tool + ' with two identical briefs and different upgrade keys',
        should: 'retire only the unfinished duplicate and carry the original verified preview to the next turn',
        actual: [
          'readyForReview' in recovered,
          reopened.pending(),
          reopened.coverage().map((entry) => entry.outcome),
          (await after.list()).length,
          'ok' in (await after.publish(gallery.slug)),
        ],
        expected: [true, undefined, ['completed', 'completed'], 0, true],
      })
    })
  }
})

test('An upgrade can unblock an app build and a changed request still gets a fresh preview', async () => {
  await fixture(async (store, work, grant) => {
    const apps = createAppsStore(join(store.stateDir, 'apps'))
    const owner = { key: 'atlas', name: 'Atlas' }
    const workspace = assignmentWorkspace(dirname(store.agentConfigFile!), work.id, work.assignment!.requestHash)
    const targets: string[] = []
    async function launch(target: string, input = gallery) {
      const journal = assignmentTerminal(store, work, grant, async (mission) => {
        targets.push(JSON.parse(mission.context!).upgradeReview.target[0])
        if (targets.length === 1) return { ...done, outcome: 'blocked', outstanding: ['Missing preview support.'] }
        return previewGallery(mission)
      })
      await journal.recover()
      const review = {
        app: gallery.slug,
        target: target.repeat(40),
        opportunity: 'Review proofs.',
        evidence: 'Preview support changed.',
      }
      const builder = appBuilder(apps, owner, work.id, workspace, undefined, [review], journal)
      return builder.build(input, (request, attempt) => journal.delegate(request, AbortSignal.timeout(5000), attempt))
    }
    const blocked = await launch('a')
    const retry = await launch('b')
    const reuse = await launch('c')
    const revised = await launch('d', { ...gallery, checks: 'Restore a skipped proof and reload.' })
    assert({
      given: 'new upgrade findings before and after a successful build, then new acceptance checks',
      should: 'retry blocked work and verify revised checks, reusing only the unchanged successful build',
      actual: [
        'readyForReview' in blocked,
        'readyForReview' in retry,
        'readyForReview' in reuse,
        'readyForReview' in revised,
        targets,
      ],
      expected: [false, true, true, true, ['a', 'b', 'd']],
    })
  })
})

test('An app receipt pins the preview, current inputs and owning work across fresh builders', async () => {
  await fixture(async (store, work, grant) => {
    const apps = createAppsStore(join(store.stateDir, 'apps'))
    const owner = { key: 'atlas', name: 'Atlas' }
    const workspace = assignmentWorkspace(dirname(store.agentConfigFile!), work.id, work.assignment!.requestHash)
    const choices = [{ id: 'proof', title: 'Proof', value: 'Skip' }]
    let issued: terminal.TerminalMission
    const harness = async (request: terminal.TerminalMission) => {
      issued = request
      return previewGallery(request)
    }
    const journal = assignmentTerminal(store, work, grant, harness)
    const builder = appBuilder(apps, owner, work.id, workspace, () => choices, undefined, journal)
    const build = (request: terminal.TerminalMission, attempt?: AppAttempt) =>
      journal.delegate(request, AbortSignal.timeout(5000), attempt)
    const result = await builder.build(gallery, build)
    const next = assignmentTerminal(store, work, grant)
    await next.recover()
    const recover = (id = work.id, key = owner.key) =>
      appBuilder(apps, { ...owner, key }, id, workspace, () => choices, undefined, next)
    const ready = await recover().reviewableApps()
    const wrongOwner = await recover('other').publish(gallery.slug)
    const wrongAgent = await recover(work.id, 'other').publish(gallery.slug)
    choices[0].value = 'Keep'
    const changed = await recover().publish(gallery.slug)
    choices[0].value = 'Skip'
    await previewGallery(issued!, 'export const proof = 2')
    const modified = await recover().publish(gallery.slug)
    assert({
      given: 'a tested build with changed ownership, input decisions, or modified files and a replacement stamp',
      should: 'publish none of the stale or substituted builds',
      actual: [
        'readyForReview' in result,
        ready,
        'error' in wrongOwner,
        'error' in wrongAgent,
        'error' in changed,
        'error' in modified,
        await recover().reviewableApps(),
        await builder.list(),
      ],
      expected: [true, [{ slug: gallery.slug, title: 'Gallery' }], true, true, true, true, undefined, []],
    })
  })
})

test('The app builder preserves the last publication when evidence is missing or the candidate changes', async () => {
  await fixture(async (store, work) => {
    const apps = createAppsStore(join(store.stateDir, 'apps'))
    const owner = { key: 'atlas', name: 'Atlas' }
    const slug = 'field-notes'
    const original = await archivedAgentApp(
      apps,
      {
        slug,
        source: 'agent',
        title: 'Field Notes',
        ownerKey: owner.key,
        ownerName: owner.name,
        code: 'export default function View(){return <div>Original</div>}',
      },
      { id: work.id },
    )
    const workspace = assignmentWorkspace(store.stateDir, work.id, work.assignment!.requestHash)
    const builder = appBuilder(apps, owner, work.id, workspace)
    const request = {
      slug,
      brief: 'Show the latest entry.',
      checks: 'Check the heading.',
    }
    const unchecked = await builder.build(request, async () => ({ ...done, checks: [] }))
    const premature = await builder.publish(slug)
    const altered = await builder.build(request, async (mission) => {
      const { output } = JSON.parse(mission.context!)
      await writeFile(
        join(workspace.directory, output),
        JSON.stringify({ slug, title: original.title, code: original.code }),
      )
      return done
    })
    const denied = await builder.publish(slug)
    assert({
      given: 'incomplete checks and a retired static candidate',
      should: 'keep both candidates out of the published app',
      actual: [
        appBrief.safeParse({ ...request, runtime: 'snapshot' }).success,
        'readyForReview' in unchecked,
        'error' in premature,
        'error' in altered,
        'error' in denied,
        (await apps.migration.get(slug))?.revision,
      ],
      expected: [false, false, true, true, true, original.revision],
    })
  })
})

test('A reviewed server takes over its own snapshot once and keeps prior decisions available', async () => {
  await fixture(async (store, work) => {
    const apps = createAppsStore(join(store.stateDir, 'apps'))
    const owner = { key: 'atlas', name: 'Atlas' }
    const slug = 'proofs'
    const original = await archivedAgentApp(
      apps,
      {
        slug,
        source: 'agent',
        title: 'Proofs',
        ownerKey: owner.key,
        code: 'export default function View(){return <div>Original</div>}',
        data: '{"label":"First proof"}',
      },
      { id: work.id },
    )
    const workspace = assignmentWorkspace(store.stateDir, work.id, work.assignment!.requestHash)
    const choices = [{ id: 'first', title: 'First proof', value: 'Keep' }]
    const builder = appBuilder(apps, owner, work.id, workspace, () => choices)
    const request = { slug, brief: 'Make the queue live.', checks: 'Skip a proof and reload.' }
    let migration: { data: string; choices: typeof choices } | undefined
    let previous: { directory: string; command: string[] } | undefined
    const build = (id: string, changeAfterPreview = false) =>
      builder.build({ ...request, brief: request.brief + ' ' + id }, async (mission) => {
        const { output, prior } = JSON.parse(mission.context!)
        if (typeof prior === 'string') migration = JSON.parse(await workspace.appFile(prior))
        else previous = prior
        const dir = join(workspace.directory, output)
        await mkdir(dir)
        await writeFile(join(dir, 'app.json'), JSON.stringify({ title: 'Review ' + id, files: ['server.ts'] }))
        await writeFile(join(dir, 'server.ts'), 'export const name = "' + id + '"')
        await writeFile(join(dir, 'test.ts'), 'export default async function check() {}')
        const stamp = await readServerBuild((name) => readFile(join(dir, name), 'utf8'))
        await writeFile(dir + '.preview', stamp.version)
        if (changeAfterPreview) await writeFile(join(dir, 'server.ts'), 'Changed after preview')
        return done
      })
    const failed = await build('changed', true)
    const refused = await builder.publish(slug)
    await build('one')
    const first = await builder.publish(slug)
    const index = await builder.list()
    const other = appBuilder(apps, owner, 'different', workspace)
    const foreign = await other.build(request, async () => {
      throw new Error('Ran outside the owning work.')
    })
    await build('two')
    const registration = join(store.stateDir, 'app-servers', slug + '.json')
    const spec = JSON.parse(await readFile(registration, 'utf8'))
    const running = join(previous!.directory, previous!.command[1])
    await writeFile(registration, JSON.stringify({ ...spec, title: 'Newer build' }))
    const stale = await builder.publish(slug)
    assert({
      given: 'a changed candidate, then a verified upgrade and two conflicting updates',
      should: 'keep one app, preserve the original evidence and refuse cross-assignment or stale writes',
      actual: [
        'error' in failed,
        'error' in refused,
        'ok' in first,
        migration?.data,
        migration?.choices,
        index.map(({ slug, runtime, workId }) => [slug, runtime, workId]),
        'error' in foreign,
        'error' in stale,
        (await builder.list())[0]?.title,
        await readFile(running, 'utf8'),
        (await apps.migration.get(slug))?.revision,
      ],
      expected: [
        true,
        true,
        true,
        original.data,
        choices,
        [[slug, 'server', work.id]],
        true,
        true,
        'Newer build',
        'export const name = "one"',
        original.revision,
      ],
    })
  })
})

test('A new attempt can read and republish the same assignment app', async () => {
  await fixture(async (store, work) => {
    const apps = createAppsStore(join(store.stateDir, 'apps'))
    const slug = 'atlas-gallery'
    const briefs = ['Start the directory.', 'Update the directory.']
    const calls: string[] = []
    const delegate = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async (mission) => {
      const { workspace, prior, output } = JSON.parse(mission.context!)
      if (prior && !prior.command?.length) throw new Error('Missing prior server.')
      calls.push(mission.objective)
      const dir = join(workspace, output)
      await mkdir(dir)
      await writeFile(
        join(dir, 'app.json'),
        JSON.stringify({ title: prior ? 'New Gallery' : 'Gallery', files: ['server.ts'] }),
      )
      await writeFile(join(dir, 'server.ts'), 'export const title = "Gallery"')
      await writeFile(join(dir, 'test.ts'), 'export default async function check() {}')
      const stamp = await readServerBuild((name) => readFile(join(dir, name), 'utf8'))
      await writeFile(dir + '.preview', stamp.version)
      return done
    })
    const next = [
      step('build', 'build_app', { slug, brief: briefs[0], checks: 'Open the preview.' }),
      step('first', 'save_app', { slug }),
      step('handoff', 'save_progress', { summary: 'Shared the first result.', notes: 'Refresh the gallery.' }),
      step('find', 'read_app', {}),
      step('inspect', 'read_app', { slug, section: 'data' }),
      step('build-next', 'build_app', {
        slug,
        brief: briefs[1],
        checks: 'Check the updated entry.',
      }),
      step('next', 'save_app', { slug }),
      step('foreign', 'share_progress', {
        summary: 'Another app',
        question: 'Another?',
        category: 'decision',
        app: { slug: 'other' },
      }),
      step('handoff2', 'ask_owner', {
        summary: 'Updated the gallery.',
        draft: 'Updated gallery.',
        question: 'Keep this entry?',
        category: 'decision',
        scope: 'item',
        reason: 'Check the remaining references.',
        app: { slug, focus: 'entry-1' },
      }),
    ]
    const model = new MockLanguageModelV4({ doStream: next })
    const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      const run = (at: string) => runAssignment({ store, id: work.id, now: at, trigger: 'scheduled' })
      await run(now)
      const workspace = assignmentWorkspace(dirname(store.agentConfigFile!), work.id, work.assignment!.requestHash)
      const builder = appBuilder(apps, { key: 'atlas', name: 'Atlas' }, work.id, workspace)
      const first = await builder.list()
      const improvement = {
        target: 'a'.repeat(40),
        app: slug,
        opportunity: 'Support live gallery updates.',
        evidence: 'The installed server supports live updates.',
      }
      store.upgradeWakes = async () => [
        {
          slug,
          workId: work.id,
          workspace: assignmentWorkspaceKey(work.id, work.assignment!.requestHash),
          improvement,
          token: 'reviewed',
          file: join(store.stateDir, 'upgrade'),
        },
      ]
      await run('2025-06-01 12:05')
      const latest = await builder.list()
      const previews = (await store.runs(work)).flatMap((run) => run.samples ?? [])
      assert({
        given: 'an upgrade finding about an existing app and an agent asking about a particular entry',
        should: 'keep one live registration, reject unowned targets and save the linked question without a static copy',
        actual: [
          calls.length,
          delegate.mock.calls.map(([mission]) => JSON.parse(mission.context!).upgradeReview),
          first[0]?.title,
          latest.map((a) => [a.title, a.workId]),
          previews.map((p) => p.preview.app),
          await apps.migration.get(slug),
        ],
        expected: [
          2,
          [undefined, improvement],
          'Gallery',
          [['New Gallery', work.id]],
          [{ slug, focus: 'entry-1' }],
          null,
        ],
      })
    } finally {
      delegate.mockRestore()
      managed.mockRestore()
      select.mockRestore()
    }
  })
})

test('The agent can retire one obsolete invitation while keeping its research and other requests', async () => {
  await fixture(async (store, work) => {
    const preview = {
      summary: 'First proof ready.',
      question: 'Which version?',
      category: 'decision' as const,
      report: 'Earlier proof.',
    }
    const other = { summary: 'Second proof ready.', question: 'Keep the logo?', category: 'question' as const }
    const problem = { summary: 'Access missing.', question: 'Reconnect the source?', category: 'problem' as const }
    const prior: AssignmentRun = {
      id: 'earlier',
      workstreamId: work.id,
      status: 'completed',
      trigger: 'scheduled',
      started: '2025-06-01 11:55',
      summary: 'Shared proofs.',
      artifactIds: [],
      samples: [{ preview }, { preview: other }, { preview: problem }],
    }
    await store.putRun(prior)
    const open = openPreviews(work, [prior])
    const idFor = (question: string) => open.find((item) => item.preview.question === question)!.revision
    const model = new MockLanguageModelV4({
      doStream: [
        step('protected', 'withdraw_request', { id: idFor(problem.question), reason: 'Try to remove a problem.' }),
        step('closed', 'withdraw_request', { id: idFor(preview.question), reason: 'The first proof was superseded.' }),
        step('handoff', 'save_progress', { summary: 'Second proof is ready.', notes: 'Check the remaining files.' }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      await runAssignment({ store, id: work.id, now, trigger: 'scheduled' })
      const state = (await store.get(work.id))!
      const remains = openPreviews(state, await store.runs(state))
      assert({
        given: 'two nonblocking questions, a problem and a successful handoff',
        should: 'record a single withdrawal without inventing an owner answer or deleting the report',
        actual: [
          remains.flatMap((item) => (item.preview.question ? [item.preview.question] : [])).sort(),
          remains.some((item) => item.preview.report === preview.report),
          state.history
            .filter((entry) => entry.requestChange)
            .map((entry) => [entry.actor, entry.requestChange?.action, entry.requestChange?.id]),
        ],
        expected: [[other.question, problem.question].sort(), true, [['sky', 'withdraw', idFor(preview.question)]]],
      })
    } finally {
      select.mockRestore()
      guest.mockRestore()
    }
  })
})
