import * as path from 'node:path'
import type { AutomationInvocation } from '#commands/lib/core/CommandContext.ts'
import * as config from '#config'
import { hash } from '#lib/jobs/files.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { pendingAppWakes } from './appWake.ts'
import { runHeartbeat, type HeartbeatResult } from './autonomy.ts'
import { readHeartbeat } from './heartbeat.ts'
import { operationalMonitor } from './maintenance/health.ts'
import { pendingRepair, repairTurn } from './maintenance/selfRepair.ts'
import { managedGuest } from './managedGuest.ts'
import { createAssignmentStore } from './work/runtime.ts'

type WakeTrigger = 'context' | 'scheduled'
type Wake = {
  now: string
  stateDir: string
  trigger: WakeTrigger
  heartbeat?: {
    revision: string
    invocation?: Omit<AutomationInvocation, 'now'> & { now: string }
    appWake?: string
    repair?: string
  }
}

/** The service can still wake the agent if scheduling or the reasoning model itself is failing. */
export async function dispatchRepair(local: typeof config, worker = agentWorker(local)) {
  if (!managedGuest()) return
  const issue = await pendingRepair(local.DIR_SKY_LOCAL)
  if (!issue) return
  const job = await readHeartbeat(local)
  if (job?.status !== 'active') return
  await worker.start(workstreamNow(), 'scheduled', { revision: job.revision, repair: issue.id })
}

/** An existing worker may have already read its inputs. On collision, recheck the files after it exits. */
export async function dispatchAppWake(local: typeof config, signal: AbortSignal, worker = agentWorker(local)) {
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

/** Hand the wake to the same worker as chat and feedback. Never occupy the Automations process for a tool turn. */
export async function dispatchHeartbeat(
  local: typeof config,
  now: string,
  invocation?: AutomationInvocation,
  trigger: WakeTrigger = 'scheduled',
): Promise<HeartbeatResult> {
  const job = managedGuest() && (await readHeartbeat(local, invocation?.name))
  if (!job || job.status !== 'active') return runHeartbeat(local, now, invocation)
  const worker = agentWorker(local)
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
  const invocation = heartbeat?.invocation
  const job = await readHeartbeat(local, invocation?.name)
  if (!managedGuest() || job?.status !== 'active' || (heartbeat && job.revision !== heartbeat.revision))
    return 'inactive'
  if (heartbeat?.appWake && !(await pendingAppWakes(local.DIR_SKY_LOCAL)).length) return 'nothing'
  if (heartbeat?.repair) {
    await repairTurn(local, createAssignmentStore(local), job, heartbeat.repair)
    return 'nothing'
  }
  const monitor = operationalMonitor(local.DIR_SKY_LOCAL)
  await monitor.beginHeartbeat(job.name)
  try {
    const result = await runHeartbeat(
      local,
      now,
      invocation && { ...invocation, now: new PlainDateTime(invocation.now) },
      createAssignmentStore(local),
      {
        waitForTurn: !!heartbeat?.appWake,
        followUp: trigger === 'context',
      },
    )
    const current = await readHeartbeat(local, job.name).catch(() => undefined)
    const completed =
      !result.deferred && managedGuest() && current?.status === 'active' && current.revision === job.revision
    await monitor.heartbeat(job.name, completed ? false : 'deferred')
    return result.outcome
  } catch (error) {
    await monitor.heartbeat(job.name, true, error)
    throw error
  }
}

export function agentWorker(local: typeof config) {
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
