import * as path from 'node:path'
import { slackAuthStatus } from '#commands/all/slack/lib/authStatus.ts'
import type * as Config from '#config'
import { collectionSources, readShared } from '#lib/agents/collectionSources.ts'
import { operationStatus } from '#lib/agents/maintenance/health.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { SendPermissions } from '#lib/messaging/permissions.ts'
import { createOutboxRuntime } from '#lib/outbox/runtime.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { getDecisionProfile, resolveDecisionProfile, taskProfile } from '#shared/ai/decisions.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createReportDelivery } from './delivery.ts'
import { createReportTransport } from './deliveryTransport.ts'
import { createWorkstreamOutbox } from './outbox.ts'
import type { PrepareWorkstreamCommunication } from './runner.ts'
import { createWorkstreamStorage } from './storage.ts'
import { WorkstreamStore, workstreamNow } from './store.ts'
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
  store.readShared = (id, version, offset) => readShared(config.DIR_BASE, config.DIR_STATE, id, version, offset)
  store.sharedSources = (query, preferred) => collectionSources(config.DIR_BASE, config.DIR_STATE, query, preferred)
  if (config.HEADLESS && terminalGuest()) {
    store.interpretFeedback = async (context, signal) => (await import('./ai.ts')).interpretFeedback(context, signal)
    store.requestReviewer = {
      build: async () => (await import('#lib/upgrade/git.ts')).gitText(config.DIR_CODE, 'rev-parse', 'HEAD'),
      review: async (context, signal) => (await import('./ai.ts')).reviewRequests(context, signal),
      active: async () => (await projectAutomation(config, store))?.status === 'active',
    }
  }
  store.operationStatus = async (id) =>
    config.HEADLESS && terminalGuest()
      ? operationStatus(config.DIR_SKY_LOCAL, config.DIR_TIME, store.today(), id)
      : { state: 'unknown', reason: 'Operational repairs require a managed agent VM.' }
  return store
}

export async function projectAutomation(config: typeof Config, store: WorkstreamStore) {
  await store.initialize()
  const { byName } = await loadAutomationDir(config.DIR_AUTOMATIONS, [path.join(store.stateDir, 'automations')])
  const job = [...byName.values()].find(({ automation }) => automation.run === 'workstreams:scan')?.automation
  return job
    ? { name: job.name, status: job.isRunnable(PlainDate.today()) ? ('active' as const) : ('paused' as const) }
    : null
}

export function createWorkstreamsRuntime(config: typeof Config): {
  store: WorkstreamStore
  agentWorkload: () => AgentWorkload | undefined
  automation: () => Promise<{ name: string; status: 'active' | 'paused' } | null>
  prepareCommunication: PrepareWorkstreamCommunication
  readCommunications: (id: string) => Promise<Record<string, unknown>[]>
  reportDelivery: ReturnType<typeof createReportDelivery>
} {
  const storage = createWorkstreamStorage(config)
  const store = createWorkstreamStore(config, storage)
  const automation = () => projectAutomation(config, store)
  const outbox = createOutboxRuntime(config)
  const communications = createWorkstreamOutbox({ workstreams: store, ...outbox, now: workstreamNow })
  const reportDelivery = createReportDelivery({
    store,
    outbox: communications,
    outboxStore: outbox.store,
    transport: createReportTransport({
      secrets: new KeychainSecretsProvider(),
      checkSlack: async (workspace, userId) => {
        if (!userId) {
          const auth = await slackAuthStatus(workspace)
          if (!auth.ok || !auth.userId || !auth.url || new URL(auth.url).origin !== new URL(workspace).origin)
            throw new Error('Check the Slack account in Settings → Connections → Slack.')
          userId = auth.userId
        }
        await new SendPermissions(config.DIR_STATE).require({ provider: 'slack', workspace, userId })
      },
      slackToken: env.get('SLACK_USER_TOKEN'),
    }),
    now: workstreamNow,
  })
  return {
    store,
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
        enabled: async () => (await automation())?.status === 'active',
      }
    },
    automation,
    prepareCommunication: communications.prepare,
    readCommunications: communications.list,
    reportDelivery,
  }
}
