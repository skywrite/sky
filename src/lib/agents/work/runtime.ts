import * as path from 'node:path'
import type * as Config from '#config'
import { collectionSources, readShared } from '#lib/agents/collectionSources.ts'
import { readHeartbeat } from '#lib/agents/heartbeat.ts'
import { operationStatus } from '#lib/agents/maintenance/health.ts'
import { managedGuest } from '#lib/agents/managedGuest.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { workstreamStoreArgs } from '#lib/workstreams/runtime.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { getDecisionProfile, resolveDecisionProfile, taskProfile } from '#shared/ai/decisions.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { AssignmentStore } from './store.ts'
import type { AgentWorkload } from './workload.ts'

export function createAssignmentStore(config: typeof Config) {
  const store = new AssignmentStore(...workstreamStoreArgs(config))
  store.agentConfigFile = path.join(config.DIR_SKY_LOCAL, 'config.jsonc')
  if (config.HEADLESS && managedGuest()) {
    store.upgradeWakes = async () => {
      const { installation } = await import('#lib/upgrade/state.ts')
      const { pendingUpgradeWakes } = await import('../upgradeWakes.ts')
      return pendingUpgradeWakes(installation(config.DIR_CODE, config.DIR_BASE, config.DIR_HOME, true), store)
    }
  }
  // Only the upgrade reads the old scheduler, so an explicit pause survives the handoff to Heartbeat.
  store.legacyAssignmentsPaused = async () => {
    const { byName } = await loadAutomationDir(config.DIR_AUTOMATIONS, [path.join(store.stateDir, 'automations')], {
      includeRetired: true,
    })
    return [...byName.values()].some(
      ({ automation }) =>
        automation.commands.some(({ run }) => run === 'workstreams:scan') && !automation.isRunnable(PlainDate.today()),
    )
  }
  store.readShared = (id, version, offset) => readShared(config.DIR_BASE, config.DIR_STATE, id, version, offset)
  store.sharedSources = (query, preferred) => collectionSources(config.DIR_BASE, config.DIR_STATE, query, preferred)
  if (config.HEADLESS && terminalGuest()) {
    store.interpretFeedback = async (context, signal) => (await import('./ai.ts')).interpretFeedback(context, signal)
    const reviews = async () => (await import('#lib/agents/requestReviewWorker.ts')).requestReviewWorker(config, store)
    store.requestReviews = {
      start: async (records) => (await reviews()).start(records),
      warning: async () => (await reviews()).warning(),
    }
  }
  store.operationStatus = async (id) =>
    config.HEADLESS && terminalGuest()
      ? operationStatus(config.DIR_SKY_LOCAL, config.DIR_TIME, store.today(), id)
      : { state: 'unknown', reason: 'Operational repairs require a managed agent VM.' }
  return store
}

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
