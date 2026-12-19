import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import * as terminal from '#lib/agents/terminal/mod.ts'
import { guestAssignments } from '#service/handler/agents/assignments.ts'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { runWorkstream } from './runner.ts'
import { WorkstreamStore } from './store.ts'
import { assignmentTerminal } from './terminalAssignment.ts'
import type { WorkstreamRecord } from './types.ts'

const now = '2025-06-01 12:00'
const mission = {
  objective: 'Inspect the committed readers and compare the notebook formats.',
  constraints: 'Report only.',
}
const report = 'The new reader still accepts the old heading.'
async function fixture(check: (store: WorkstreamStore, work: WorkstreamRecord, grant: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'sky-terminal-assignment-'))
  const store = new WorkstreamStore(join(root, 'projects'), join(root, 'state'), root, () => '2025-06-01')
  try {
    await mkdir(join(root, 'me'))
    await writeFile(join(root, 'me/about.md'), 'Analyze software upgrades.')
    const assignments = guestAssignments({
      store,
      now: () => now,
      identityTime: () => now,
      planDay: async (key) => (await store.get(key))!,
      setup: async () => {},
      automation: async () => null,
      run: async () => {
        throw new Error('The test starts the project explicitly.')
      },
    })
    const { selected } = await assignments.submit('atlas', {
      action: 'assign',
      requestId: 'check-atlas',
      title: 'Atlas upgrade',
      brief: mission.objective,
    })
    const { id } = selected!
    await check(store, (await store.get(id))!, (await store.getGrant(id)).revision)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function completion(value: unknown): LanguageModelV4GenerateResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  }
}

test('A guest assignment delegates once, then Sky writes and checks the report', async () => {
  await fixture(async (store, work, grant) => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        completion({ summary: 'Check the Git history.', draft: '', question: '', delegate_to_terminal_agent: mission }),
        completion({ summary: 'Incomplete' }),
        completion({ summary: 'Checked the reader.', draft: report, question: '' }),
      ],
    })
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const phases: unknown[] = []
    const run = spyOn(terminal, 'delegateToTerminalAgent').mockImplementation(async () => {
      phases.push((await store.runs(work))[0]?.phase)
      return report
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      let sources: unknown
      let required: unknown
      const result = await runWorkstream({
        store,
        id: work.id,
        now,
        trigger: 'context',
        verifyAction: async (context) => {
          sources = context.sources
          required = context.requiredSourceIds
          phases.push((await store.runs(work))[0]?.phase)
          return {
            satisfied: true,
            rationale: report,
            artifactEvidence: [report],
            missingInputs: [],
            sourceEvidence: [{ sourceId: 'terminal-report', quote: report }],
            requiresExternalResult: false,
          }
        },
      })
      const saved = await store.get(work.id)
      const resumed = assignmentTerminal(store, work, grant)
      assert({
        given: 'an invalid first synthesis, followed by an independent deliverable check and recovery',
        should: 'repeat only the synthesis, expose cited evidence to the checker and reuse the finished report',
        actual: [
          result.status,
          run.mock.calls[0]?.[0],
          model.doGenerateCalls.length,
          JSON.stringify(model.doGenerateCalls[2]?.prompt).includes(report),
          JSON.stringify(sources ?? []).includes(report),
          saved?.activities[0]?.actionVerification?.outcome,
          await resumed.previous(),
          run.mock.calls.length,
          required,
          phases,
        ],
        expected: [
          'completed',
          mission,
          3,
          true,
          true,
          'accepted',
          report,
          1,
          ['terminal-report'],
          ['terminal', 'terminal_review'],
        ],
      })
    } finally {
      select.mockRestore()
      run.mockRestore()
      guest.mockRestore()
    }
  })
})

test('Canceling a running project interrupts its terminal session', async () => {
  await fixture(async (store, work, grant) => {
    const worker = assignmentTerminal(store, work, grant, async (_mission, signal) => {
      await store.put({ ...work, state: 'canceled' }, work.revision)
      return new Promise<string>((resolve) => {
        signal.addEventListener('abort', () => resolve('obsolete result'), { once: true })
      })
    })
    const result = await worker.delegate(mission, AbortSignal.timeout(4000)).catch((error: Error) => error.message)
    assert({
      given: 'cancellation after the worker starts',
      should: 'stop it and withhold its result from the reviewer',
      actual: [result.includes('assignment or its permissions changed'), worker.evidence()],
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
      return report
    }
    const start = (attempt: WorkstreamRecord, revision = grant) =>
      assignmentTerminal(store, attempt, revision, harness)
        .delegate(mission, signal)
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
