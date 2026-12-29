import * as path from 'node:path'
import type { AutomationInvocation } from '#commands/lib/core/CommandContext.ts'
import * as config from '#config'
import {
  attention,
  runAssignment,
  type RunAssignmentOptions,
  type AssignmentWorkReport,
} from '#lib/agents/work/runner.ts'
import { runAgentWorkload, type AgentWorkload } from '#lib/agents/work/workload.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { hash } from '#lib/outbox/files.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { pendingAppWakes } from './appWake.ts'
import { runHeartbeat, type HeartbeatResult } from './autonomy.ts'
import { readHeartbeat } from './heartbeat.ts'
import { operationalMonitor } from './maintenance/health.ts'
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
    appsOnly?: boolean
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
    appsOnly: options.appsOnly,
    result,
    run: (id, selection) => runAssignment({ ...options, id, selection, trigger: options.trigger ?? 'scheduled' }),
    attention: (id, reason) => attention(options.store, id, now, reason),
  })
  result.outcome = result.failed ? 'failed' : result.reviewed ? 'acted' : 'nothing'
  return result
}

type WakeTrigger = 'context' | 'scheduled'
type Wake = {
  now: string
  stateDir: string
  trigger: WakeTrigger
  heartbeat?: { revision: string; invocation?: Omit<AutomationInvocation, 'now'> & { now: string }; appWake?: string }
}

async function processWake(
  runtime: ReturnType<typeof createAssignmentRuntime>,
  now: string,
  trigger: WakeTrigger,
  appsOnly = false,
) {
  if (!(await runtime.agentWorkload()?.enabled())) return
  return runAgentAssignments({ ...runtime, now, trigger, appsOnly, maxDurationMs: 2 * 60_000 })
}

/** An existing worker may have already read its inputs. On collision, recheck the files after it exits. */
export async function dispatchAppWake(local: typeof config, signal: AbortSignal, worker = assignmentWorker(local)) {
  while (!signal.aborted && managedGuest()) {
    const pending = await pendingAppWakes(local.DIR_SKY_LOCAL)
    if (!pending.length) return
    const job = await readHeartbeat(local)
    if (signal.aborted || job?.status !== 'active') return
    const appWake = hash(JSON.stringify(pending.map(({ file, token }) => [file, token])))
    const wake = await worker.start(workstreamNow(), 'context', { revision: job.revision, appWake })
    if (wake.status !== 'running' || wake.input.heartbeat?.appWake === appWake) return
    await worker.wait(wake.id, signal).catch(() => {})
  }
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

/** Hand the wake to the same worker as chat and feedback. Never occupy the Automations process for a tool turn. */
export async function dispatchHeartbeat(
  local: typeof config,
  now: string,
  invocation?: AutomationInvocation,
  trigger: WakeTrigger = 'scheduled',
): Promise<HeartbeatResult> {
  const job = managedGuest() && (await readHeartbeat(local, invocation?.name))
  if (!job || job.status !== 'active')
    return runHeartbeat(local, now, invocation, undefined, {
      wakeAssignments: () => wakeAgentWork(local, now),
    })
  const worker = assignmentWorker(local)
  const wake = await worker.start(now, trigger, {
    revision: job.revision,
    invocation: invocation && { ...invocation, now: invocation.now.toString() },
  })
  if (wake.status === 'failed') throw new Error('Could not start the agent worker.')
  return {
    outcome: 'nothing',
    deferred: true,
    message:
      wake.input.now === now && wake.input.heartbeat
        ? 'The agent is working. See Heartbeat for progress.'
        : 'The agent is already working. Saved changes remain available on its next turn.',
  }
}

export default async function runWake({ now, stateDir, trigger, heartbeat }: Wake, local = config) {
  if (workstreamStoragePaths(local).stateDir !== stateDir)
    throw new Error('The agent workspace changed before work could start.')
  const runtime = createAssignmentRuntime(local)
  if (!heartbeat) return (await processWake(runtime, now, trigger))?.outcome ?? 'inactive'
  const invocation = heartbeat.invocation
  const job = await readHeartbeat(local, invocation?.name)
  if (!managedGuest() || job?.status !== 'active' || job.revision !== heartbeat.revision) return 'inactive'
  if (heartbeat.appWake) {
    const pending = await pendingAppWakes(local.DIR_SKY_LOCAL)
    if (!pending.length) return 'nothing'
    if (pending.every((wake) => wake.workId))
      return (await processWake(runtime, now, trigger, true))?.outcome ?? 'inactive'
  }
  const monitor = operationalMonitor(local.DIR_SKY_LOCAL)
  let accepted = false
  try {
    const result = await runHeartbeat(
      local,
      now,
      invocation && { ...invocation, now: new PlainDateTime(invocation.now) },
      runtime.store,
      {
        waitForTurn: !!heartbeat.appWake,
        wakeAssignments: async () => {
          accepted = true
        },
      },
    )
    if (!result.deferred) await monitor.heartbeat(job.name, false)
    return result.outcome
  } catch (error) {
    await monitor.heartbeat(job.name, true)
    throw error
  } finally {
    // Never enqueue a second copy of this worker. Existing grants and interrupted attempts retain their own checks.
    if (accepted || trigger === 'context') await processWake(runtime, now, trigger, !!heartbeat.appWake && !accepted)
  }
}

/** The time budget applies between attempts. A single attempt may take much longer
 * than a Heartbeat interval, so acknowledge the handoff after the worker starts. */
export function assignmentWorker(local: typeof config) {
  const { stateDir } = workstreamStoragePaths(local)
  const worker = guestJob<Wake, Awaited<ReturnType<typeof runWake>>>(local, 'agent-work', import.meta.url)
  return {
    start: (now: string, trigger: WakeTrigger = 'scheduled', heartbeat?: Wake['heartbeat']) =>
      worker.start({ now, stateDir, trigger, heartbeat }),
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
