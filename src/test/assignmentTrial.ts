import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentDocument } from '#lib/agents/document.ts'
import type { TerminalHarness } from '#lib/agents/terminal/mod.ts'
import type { WorkPolicy } from '#lib/agents/workPolicy.ts'
import { assessAssignment, draftAssignment } from '#lib/workstreams/ai.ts'
import { assignmentChecks, type OutcomeProbe } from '#lib/workstreams/assignmentChecks.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import { assignmentTerminal } from '#lib/workstreams/terminalAssignment.ts'
import { guestAssignments } from '#service/handler/agents/assignments.ts'

export const now = '2025-06-01 12:00'
export const profile = 'You investigate software issues and verify results.'

export type AssignmentTrialOptions = {
  autonomous?: boolean
  workPolicy?: Partial<WorkPolicy>
}

export async function withAssignment<T>(
  brief: string,
  run: (store: WorkstreamStore, id: string) => Promise<T>,
  document?: AgentDocument,
  about = profile,
  options?: AssignmentTrialOptions,
) {
  const root = await mkdtemp(join(tmpdir(), 'sky-assignment-trial-'))
  const store = new WorkstreamStore(join(root, 'projects'), join(root, 'state'), root, () => '2025-06-01')
  try {
    await mkdir(join(root, 'me'))
    await writeFile(join(root, 'me/about.md'), about)
    if (options?.autonomous !== undefined || options?.workPolicy !== undefined) {
      const autonomous = options.workPolicy?.autonomous ?? Boolean(options.autonomous)
      const workPolicy: WorkPolicy = {
        version: 1,
        autonomous,
        initiative: options.workPolicy?.initiative ?? autonomous,
        checkFirst: options.workPolicy?.checkFirst ?? false,
        autoComplete: options.workPolicy?.autoComplete ?? autonomous,
        automaticCheckout: options.workPolicy?.automaticCheckout ?? false,
        monitorFolders: options.workPolicy?.monitorFolders ?? false,
      }
      store.agentConfigFile = join(root, 'config.jsonc')
      await writeFile(
        store.agentConfigFile,
        JSON.stringify({ agent: { name: 'Atlas', role: 'Evaluator', workPolicy } }),
      )
    }
    const host = guestAssignments({
      store,
      now: () => now,
      identityTime: () => now,
      planDay: async (key) => (await store.get(key))!,
      setup: async () => {},
      automation: async () => null,
      run: async () => {
        throw new Error('The trial starts the project explicitly.')
      },
    })
    const { selected } = await host.submit('atlas', {
      action: 'assign',
      requestId: 'check-atlas',
      title: 'Atlas',
      brief,
      ...(document && { document }),
    })
    return await run(store, selected!.id)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export function trial(
  brief: string,
  run: TerminalHarness,
  attachedDocument?: AgentDocument,
  probe?: OutcomeProbe,
  options?: AssignmentTrialOptions,
) {
  return withAssignment(
    brief,
    async (store, id) => {
      const work = (await store.get(id))!
      const grant = await store.getGrant(id)
      const signal = AbortSignal.timeout(300000)
      const autonomous = Boolean(work.assignment?.autonomous)
      const terminal = assignmentTerminal(store, work, grant.revision, run, false, undefined, autonomous)
      const checks = assignmentChecks({
        work,
        activity: work.activities[0],
        grant,
        now,
        runId: 'trial',
        assess: assessAssignment,
        signal,
        terminal,
        probe,
        shared: [],
        search: async () => [],
        artifacts: [],
      })
      const result = await draftAssignment(
        {
          profile,
          brief,
          title: 'Atlas',
          attachedDocument,
          autoComplete: work.assignment?.autoComplete,
          workPolicy: work.assignment?.workPolicy,
        },
        signal,
        checks,
      )
      const accepted =
        !!result.draft &&
        !result.question &&
        (await checks.verify(result.draft, result.todos, result.summary)).outcome === 'accepted'
      return { ...result, accepted, missions: (await terminal.recover()).missions.length }
    },
    attachedDocument,
    profile,
    options,
  )
}
