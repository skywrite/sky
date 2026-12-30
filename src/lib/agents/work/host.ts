import type * as Config from '#config'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { readHeartbeat } from '../heartbeat.ts'
import { managedGuest } from '../managedGuest.ts'
import { dispatchHeartbeat } from '../worker.ts'
import type { AssignmentHost } from './handoff.ts'
import { createAssignmentStore } from './runtime.ts'

/** Chat and Work both notify the agent after saving owner input. */
export function createAssignmentHost(config: typeof Config): AssignmentHost {
  const store = createAssignmentStore(config)
  return {
    store,
    now: workstreamNow,
    identityTime: workstreamIdentityTime,
    planDay: (id, activityId, day, revision) =>
      planWorkstreamDay({ store, timeDir: config.DIR_TIME, now: workstreamNow }, id, activityId, day, revision),
    assignmentsActive: async () => (await readHeartbeat(config))?.status === 'active',
    heartbeat: () => readHeartbeat(config),
    wakeAgent: managedGuest() ? () => dispatchHeartbeat(config, workstreamNow(), undefined, 'context') : undefined,
  }
}
