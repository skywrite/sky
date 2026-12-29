import type * as Config from '#config'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { readHeartbeat } from '../heartbeat.ts'
import { managedGuest } from '../managedGuest.ts'
import { dispatchHeartbeat, wakeAgentWork } from '../worker.ts'
import type { AssignmentHost } from './handoff.ts'
import { createAssignmentRuntime } from './runtime.ts'

/** Handoffs can wake the same queue between scheduled Heartbeats. */
export function createAssignmentHost(config: typeof Config): AssignmentHost {
  const runtime = createAssignmentRuntime(config)
  const { store } = runtime
  return {
    store,
    now: workstreamNow,
    identityTime: workstreamIdentityTime,
    planDay: (id, activityId, day, revision) =>
      planWorkstreamDay({ store, timeDir: config.DIR_TIME, now: workstreamNow }, id, activityId, day, revision),
    assignmentsActive: async () => (await runtime.agentWorkload()?.enabled()) ?? false,
    heartbeat: () => readHeartbeat(config),
    wakeAgent: managedGuest() ? () => dispatchHeartbeat(config, workstreamNow(), undefined, 'context') : undefined,
    wakeAssignments: () => wakeAgentWork(config, workstreamNow(), 'context', runtime),
  }
}
