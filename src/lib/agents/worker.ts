import * as path from 'node:path'
import * as config from '#config'
import {
  attention,
  runAssignment,
  type RunAssignmentOptions,
  type AssignmentWorkReport,
} from '#lib/agents/work/runner.ts'
import { runAgentWorkload, type AgentWorkload } from '#lib/agents/work/workload.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { managedGuest } from './managedGuest.ts'
import { migrateAgentState, PartialAgentUpgrade } from './migrations.ts'
import { createAssignmentRuntime } from './work/runtime.ts'

/** The accepted-work queue belongs to the agent. Heartbeat and immediate handoffs share its durable lock. */
export async function runAgentAssignments(
  options: Omit<RunAssignmentOptions, 'id' | 'trigger' | 'selection'> & {
    agentWorkload: () => AgentWorkload | undefined
    limit?: number
    maxDurationMs?: number
    clock?: () => number
    trigger?: WakeTrigger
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

type WakeTrigger = 'context' | 'scheduled'
type Wake = { now: string; stateDir: string; trigger: WakeTrigger }

async function processWake(runtime: ReturnType<typeof createAssignmentRuntime>, now: string, trigger: WakeTrigger) {
  if (!(await runtime.agentWorkload()?.enabled())) return
  return runAgentAssignments({ ...runtime, now, trigger, maxDurationMs: 2 * 60_000 })
}

/** A managed guest accepts handoffs into the same detached worker used by Heartbeat. */
export function wakeAgentWork(
  local: typeof config,
  now: string,
  trigger: WakeTrigger = 'scheduled',
  runtime?: ReturnType<typeof createAssignmentRuntime>,
) {
  if (managedGuest()) return assignmentWorker(local).start(now, trigger)
  return processWake(runtime ?? createAssignmentRuntime(local), now, trigger)
}

export default async function runWake({ now, stateDir, trigger }: Wake) {
  if (workstreamStoragePaths(config).stateDir !== stateDir)
    throw new Error('The agent workspace changed before work could start.')
  return (await processWake(createAssignmentRuntime(config), now, trigger))?.outcome ?? 'inactive'
}

/** The time budget applies between attempts. A single attempt may take much longer
 * than a Heartbeat interval, so acknowledge the handoff after the worker starts. */
export function assignmentWorker(local: typeof config) {
  const { stateDir } = workstreamStoragePaths(local)
  const worker = guestJob<Wake, Awaited<ReturnType<typeof runWake>>>(local, 'agent-work', import.meta.url)
  return {
    start: (now: string, trigger: WakeTrigger = 'scheduled') => worker.start({ now, stateDir, trigger }),
    wait: worker.wait,
  }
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
