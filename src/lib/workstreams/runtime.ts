import * as path from 'node:path'
import type * as Config from '#config'
import { collectionSources, readShared } from '#lib/agents/collectionSources.ts'
import { readHeartbeat } from '#lib/agents/heartbeat.ts'
import { operationStatus } from '#lib/agents/maintenance/health.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { getDecisionProfile, resolveDecisionProfile, taskProfile } from '#shared/ai/decisions.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createWorkstreamStorage } from './storage.ts'
import { workstreamNow, WorkstreamStore } from './store.ts'
import type { AgentWorkload } from './workload.ts'

export function createWorkstreamStore(config: typeof Config, storage = createWorkstreamStorage(config)) {
  const store = new WorkstreamStore(
    storage.dir,
    storage.stateDir,
    config.DIR_BASE,
    () => {
      try {
        return fetchNowSync({ timeDir: config.DIR_TIME, headless: config.HEADLESS }).plainDateTime.plainDate.ymd
      } catch {
        // A new notebook can receive an assignment before its first journal day.
        return PlainDate.today().ymd
      }
    },
    storage.contentRoot,
    storage.initialize,
  )
  store.agentConfigFile = path.join(config.DIR_SKY_LOCAL, 'config.jsonc')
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
    store.requestReviewer = {
      build: async () => (await import('#lib/upgrade/git.ts')).gitText(config.DIR_CODE, 'rev-parse', 'HEAD'),
      review: async (context, signal) => (await import('./ai.ts')).reviewRequests(context, signal),
      active: async () => (await readHeartbeat(config))?.status === 'active',
    }
  }
  store.operationStatus = async (id) =>
    config.HEADLESS && terminalGuest()
      ? operationStatus(config.DIR_SKY_LOCAL, config.DIR_TIME, store.today(), id)
      : { state: 'unknown', reason: 'Operational repairs require a managed agent VM.' }
  return store
}

export function createWorkstreamsRuntime(config: typeof Config): {
  store: WorkstreamStore
  reportTime: () => string
  agentWorkload: () => AgentWorkload | undefined
} {
  const storage = createWorkstreamStorage(config)
  const store = createWorkstreamStore(config, storage)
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
