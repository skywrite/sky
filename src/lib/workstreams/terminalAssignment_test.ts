import { spyOn } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import * as activity from '#lib/agents/software/activity.ts'
import * as jobs from '#lib/agents/terminal/jobs.ts'
import * as terminal from '#lib/agents/terminal/mod.ts'
import { hash } from '#lib/outbox/files.ts'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { now, withAssignment } from '../../test/assignmentTrial.ts'
import { runWorkstream } from './runner.ts'
import type { WorkstreamStore } from './store.ts'
import { assignmentTerminal } from './terminalAssignment.ts'
import type { WorkstreamRecord } from './types.ts'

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

async function fixture(check: (store: WorkstreamStore, work: WorkstreamRecord, grant: string) => Promise<void>) {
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
  return {
    stream: simulateReadableStream<LanguageModelV4StreamPart>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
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
      const result = await runWorkstream({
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
        should: 'return feedback, persist both results, check each distinct draft once and stop for owner review',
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
          2,
          true,
          'accepted',
          'waiting',
          2,
          'Diff inspected.',
          ['terminal', 'terminal_review', 'terminal', 'terminal_review'],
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
    const memory = await assignmentTerminal(store, work, grant).recover()
    assert({
      given: 'a completed receipt written before structured reporting',
      should: 'retain the earlier finding as unverified evidence',
      actual: [memory.missions[0]?.result?.outcome, memory.missions[0]?.result?.report],
      expected: ['partial', report],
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
      const result = await runWorkstream({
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
      const tools = JSON.stringify(model.doStreamCalls[0].tools)
      assert({
        given: 'a shared document triggers an assigned review with another authorized source',
        should: 'search, recheck fresh evidence and await owner review without exposing terminal or delivery tools',
        actual: [
          result.status,
          queries.filter((q) => q === 'launch schedule').length,
          tools.includes('delegate_to_terminal_agent'),
          tools.includes('install_packages'),
          tools.includes('send_email'),
          task.state,
          task.actionVerification?.outcome,
        ],
        expected: ['completed', 2, false, false, false, 'waiting', 'accepted'],
      })
    } finally {
      select.mockRestore()
      guest.mockRestore()
    }
  })
})

test('A restriction prevents another mission and cannot be accepted by an optimistic checker', async () => {
  await fixture(async (store, work) => {
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', 'delegate_to_terminal_agent', mission),
        step('b', 'finish_assignment', { summary: 'All done.', draft: 'Finished.' }),
        step('c', 'delegate_to_terminal_agent', followUp),
        step('d', 'ask_owner', { summary: 'Blocked.', draft: '', question: 'Can you supply the missing input?' }),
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
      await runWorkstream({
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
        expected: [1, 0, 'Can you supply the missing input?'],
      })
    } finally {
      select.mockRestore()
      run.mockRestore()
      guest.mockRestore()
    }
  })
})

test('A restart keeps the evidence and mission budget across rephrased retries', async () => {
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
      should: 'avoid replay and refuse a fifth distinct mission',
      actual: [calls, String(next).includes('budget is exhausted')],
      expected: [4, true],
    })
  })
})

test('Repeated partial missions stop even when the requested objectives keep changing', async () => {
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
    const reason = await worker()
      .delegate({ objective: 'Check the records once more.' }, signal)
      .catch((error: Error) => error.message)
    assert({
      given: 'the same incomplete evidence across two different missions and a restart',
      should: 'pause for new information',
      actual: [calls, String(reason).includes('identical incomplete evidence')],
      expected: [2, true],
    })
  })
})
