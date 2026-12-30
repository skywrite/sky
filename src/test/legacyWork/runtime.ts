import * as path from 'node:path'
import type * as Config from '#config'
import { readHeartbeat } from '#lib/agents/heartbeat.ts'
import { createAssignmentStore } from '#lib/agents/work/runtime.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { getDecisionProfile, resolveDecisionProfile, taskProfile } from '#shared/ai/decisions.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import type { AgentWorkload } from './workload.ts'

export function createAssignmentRuntime(config: typeof Config): {
  store: AssignmentStore
  reportTime: () => string
  agentWorkload: () => AgentWorkload | undefined
} {
  const store = createAssignmentStore(config)
  return {
    store,
    reportTime: workstreamNow,
    agentWorkload: () => {
      const settings = readSkyConfigFile(path.join(config.DIR_SKY_LOCAL, 'config.jsonc'))?.parsed
      const identity = agentIdentity(settings?.agent)
      if (!identity) return
      const preset = taskProfile('agent-priority', settings?.ai)
      return {
        ...identity,
        timeDir: config.DIR_TIME,
        preset,
        model: () => resolveDecisionProfile(getDecisionProfile(preset, settings?.ai)),
        enabled: async () => (await readHeartbeat(config))?.status === 'active',
      }
    },
  }
}
