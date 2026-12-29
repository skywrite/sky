import * as path from 'node:path'
import * as config from '#config'
import { createProcessJob } from '#lib/jobs/mod.ts'
import {
  attention,
  runAssignment,
  type RunAssignmentOptions,
  type AssignmentWorkReport,
} from '#lib/workstreams/runner.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { runAgentWorkload, type AgentWorkload } from '#lib/workstreams/workload.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { migrateAgentState, PartialAgentUpgrade } from './migrations.ts'

/** The accepted-work queue belongs to the agent. Heartbeat and immediate handoffs share its durable lock. */
export async function runAgentAssignments(
  options: Omit<RunAssignmentOptions, 'id' | 'trigger' | 'selection'> & {
    agentWorkload: () => AgentWorkload | undefined
    limit?: number
    maxDurationMs?: number
    clock?: () => number
    trigger?: 'context' | 'scheduled'
  },
): Promise<AssignmentWorkReport> {
  const result: AssignmentWorkReport = {
    outcome: 'nothing',
    considered: 0,
    reviewed: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  }
  const agent = options.agentWorkload()
  if (!agent || !(await agent.enabled())) return result
  let upgraded: ReadonlySet<string> | undefined
  try {
    await migrateAgentState(options.store)
  } catch (error) {
    if (!(error instanceof PartialAgentUpgrade)) throw error
    upgraded = error.ready
    result.errors.push({ id: 'upgrade', message: error.message })
    result.failed++
  }
  const now = new PlainDateTime(options.now).normalize().toString()
  await runAgentWorkload({
    agent,
    current: options.agentWorkload,
    upgraded,
    store: options.store,
    now,
    limit: options.limit,
    maxDurationMs: options.maxDurationMs,
    clock: options.clock,
    result,
    run: (id, selection) => runAssignment({ ...options, id, selection, trigger: options.trigger ?? 'scheduled' }),
    attention: (id, reason) => attention(options.store, id, now, reason),
  })
  result.outcome = result.failed ? 'failed' : result.reviewed ? 'acted' : 'nothing'
  return result
}

export async function wakeAgentWork(local: typeof config, now: string) {
  const { createWorkstreamsRuntime } = await import('#lib/workstreams/runtime.ts')
  const runtime = createWorkstreamsRuntime(local)
  if (!(await runtime.agentWorkload()?.enabled())) return
  return runAgentAssignments({ ...runtime, now, maxDurationMs: 2 * 60_000 })
}

type Wake = { now: string; stateDir: string }

export default async function runWake({ now, stateDir }: Wake) {
  if (workstreamStoragePaths(config).stateDir !== stateDir)
    throw new Error('The agent workspace changed before work could start.')
  return (await wakeAgentWork(config, now))?.outcome ?? 'inactive'
}

/** The time budget applies between attempts. A single attempt may take much longer
 * than a Heartbeat interval, so acknowledge the handoff after the worker starts. */
export function assignmentWorker(local: typeof config) {
  const { stateDir } = workstreamStoragePaths(local)
  const worker = guestJob<Wake, Awaited<ReturnType<typeof runWake>>>(local, 'agent-work', import.meta.url)
  return { start: (now: string) => worker.start({ now, stateDir }), wait: worker.wait }
}

export function guestJob<Input, Result>(local: typeof config, name: string, module: string) {
  return createProcessJob<Input, Result>({
    dir: path.join(workstreamStoragePaths(local).stateDir, 'jobs', name),
    module,
    cwd: local.DIR_CODE_SRC,
    env: {
      HOME: local.DIR_HOME,
      SKY_DIR: local.DIR_BASE,
      SKY_DATA_DIR: local.DIR_USER_DATA,
      SKY_CODE_DIR: local.DIR_CODE,
    },
  })
}
