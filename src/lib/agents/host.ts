import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { CalendarEdit } from '#lib/calendar/protocol.ts'
import type { DiscoverCalendars } from '#lib/calendar/source.ts'
import type { GuestRequests } from '#lib/involvement/guest.ts'
import type { Involvement } from '#lib/involvement/owner.ts'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { readSystemTimezone } from '#lib/sys/systemTimezone.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { AGENTS_FOLDER } from '#shared/config/roots.ts'
import { epochMillisecondsNow, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { browserMode, copyPortrait, finishBackground, taskStatus } from './background.ts'
import type { BrokerManager } from './broker/manager.ts'
import type { FolderCommand } from './folders/protocol.ts'
import type { Heartbeat } from './heartbeat.ts'
import { warmImage } from './images.ts'
import type { AgentInference } from './inference/manager.ts'
import type { LessonCommand } from './lessons.ts'
import { hostPhase, recoverOnHost, type DiagnoseRecovery } from './maintenance/hostRepair.ts'
import { maintenanceNotices, type ReadMaintenance, type Reachability } from './maintenance/notices.ts'
import type { Incident, MaintenanceReport } from './maintenance/report.ts'
import { rescueRequest } from './maintenance/rescue.ts'
import type { UpdateAnswer, UpdateReview } from './maintenance/review.ts'
import { migrateBuiltBrief, storedWorkPolicy } from './policyMigration.ts'
import {
  maxPortraitBytes,
  portraitPath,
  replacePortrait,
  portraitVersion,
  readPortrait,
  validPortrait,
} from './portrait.ts'
import { repositories, type RepositoryAction } from './repositories.ts'
import { planSchema } from './resources.ts'
import { clearRestarts, nextStep, readRestarts, rebootRequest, saveRestarts, wentDown } from './restarts.ts'
import {
  actualResources,
  sampleMachine,
  checkFolder,
  findSmolvm,
  checkMachine,
  health,
  machine,
  mountPaths,
  pendingBeamFile,
  stageFile,
  stateDir,
  vmName,
  type Operation,
  type Roots,
} from './runtime.ts'
import { stopMachine, verifyDisksClosed } from './shutdown.ts'
import type { AgentSoftware } from './software/manager.ts'
import { jobs as softwareJobs } from './software/state.ts'
import {
  agentKey,
  agentName,
  selfKey,
  type AgentAction,
  type AgentBrief,
  type AgentSetup,
  type AgentsReport,
  type AgentSummary,
  type NotebookAgent,
} from './types.ts'
import { defaultWorkPolicy, WorkPolicy } from './workPolicy.ts'

export const agentBrief = z.strictObject({
  outcome: z.string().trim().min(1).max(1000).optional(),
  name: z.string().trim().min(1).max(40).regex(agentName),
  role: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\r\n]+$/),
  responsibilities: z.string().trim().min(1).max(5000),
  success: z.string().trim().min(1).max(4000),
  personality: z.string().trim().min(1).max(4000),
})
const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const harness = z.enum(['pi', 'codex'])
const preferences = agentBrief.pick({ name: true, role: true }).extend({
  harness: harness.optional(),
  workPolicy: storedWorkPolicy.optional(),
  revision: z.number().int().nonnegative(),
  plan: planSchema.optional(),
  hidePortrait: z.boolean().optional(),
})
export const profileVersion = z.strictObject({
  registration: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
})
export const profileEdit = z.discriminatedUnion('action', [
  profileVersion.extend({ action: z.literal('harness'), harness }),
  profileVersion.extend({ action: z.literal('workPolicy'), workPolicy: WorkPolicy }),
  profileVersion.extend({ action: z.literal('resources'), plan: planSchema }),
  profileVersion.extend({
    action: z.literal('identity'),
    name: agentBrief.shape.name,
    role: agentBrief.shape.role,
    photo: z
      .string()
      .min(1)
      .max(Math.ceil(maxPortraitBytes / 3) * 4)
      .nullable()
      .optional(),
  }),
])
export const portraitPreview = profileVersion.extend({
  name: agentBrief.shape.name,
  role: agentBrief.shape.role,
  appearance: z.string().trim().max(160),
})
const settingsFile = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'profile.json')

async function codingModels(codex = false) {
  const { codexPreset } = await import('#universal/ai/codex.ts')
  const { prettyModel } = await import('#universal/ai/modelName.ts')
  const { effortLabel, presetEffort } = await import('#universal/ai/effort.ts')
  const { PROFILES } = await import('#shared/ai/models.ts')
  const seen = new Set<string>()
  return Object.entries(PROFILES).flatMap(([value, profile]) => {
    if (codex)
      return codexPreset(profile)
        ? [{ value, label: prettyModel(profile.model) + ' · ' + effortLabel(presetEffort(profile)) }]
        : []
    if (!['anthropic', 'openai', 'gemini', 'openrouter'].includes(profile.provider) || seen.has(profile.model))
      return []
    seen.add(profile.model)
    return [{ value, label: profile.label || profile.model }]
  })
}

const recordSchema = agentBrief.extend({
  harness: harness.optional(),
  workPolicy: storedWorkPolicy.optional(),
  codexModel: z.string().optional(),
  codingModel: z.string().optional(),
  useForReasoning: z.boolean().optional(),
  plan: planSchema.optional(),
  portraitRequested: z.boolean().optional(),
  key: z.string().regex(keyPattern),
  port: z.number().int().min(1024).max(65535),
  timezone: z.string(),
})
type RecordData = z.infer<typeof recordSchema> & { registration: string; revision?: number; hidePortrait?: boolean }
export interface HostConfig {
  DIR_SKY_LOCAL: string
  TIMEZONE?: string
  agentRoots(key: string): Roots
}
export class AgentError extends Error {}
class AgentNotFound extends AgentError {}

function choosePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string') reject(new AgentError('No local port available. Try again.'))
        else resolve(address.port)
      })
    })
  })
}

export function profile(brief: AgentBrief) {
  const today = PlainDate.today().ymd
  return [
    '---',
    'name: ' + JSON.stringify(brief.name),
    'created: ' + today,
    'updated: ' + today,
    '---',
    '',
    '## Role',
    '',
    brief.name + ' · ' + brief.role,
    '',
    ...(brief.outcome ? ['## Outcome', '', brief.outcome, '', '## Responsibilities', ''] : []),
    brief.responsibilities,
    '',
    '## Success criteria',
    '',
    brief.success,
    '',
    '## Personality',
    '',
    brief.personality,
    '',
  ].join('\n')
}

const lifecycle = (roots: Roots) =>
  createProcessJob<Operation, void>({
    dir: path.join(roots.DIR_SKY_LOCAL, 'lifecycle'),
    module: new URL('./provision.ts', import.meta.url),
  })

export async function setupBusy(roots: Roots) {
  return (await lifecycle(roots).status())?.status === 'running' || (await taskStatus(roots, 'browser')) === 'running'
}

async function ensureSoftwareIdle(roots: Roots) {
  if ((await softwareJobs(roots).status())?.status === 'running')
    throw new AgentError('Software is being installed. Wait for it to finish in Profile → Software and retry.')
}

async function canGeneratePortrait() {
  const { hasKey } = await import('#shared/ai/keychainAuthFetch.ts')
  const { OPENAI_SECRET } = await import('#shared/ai/llm/openaiProvider.ts')
  const { KeychainSecretsProvider } = await import('#lib/secrets/KeychainSecretsProvider.ts')
  return hasKey(new KeychainSecretsProvider(), OPENAI_SECRET)
}

export type AgentsHostRuntime = {
  diagnoseRecovery?: DiagnoseRecovery
  calendars?: DiscoverCalendars
  findSmolvm: typeof findSmolvm
  lifecycle: typeof lifecycle
  machine: typeof machine
  health: typeof health
  onHealthy?: (key: string) => Promise<void> | void
}

export function createAgentsHost(
  config: HostConfig,
  runtime: AgentsHostRuntime = { findSmolvm, lifecycle, machine, health },
  portraitAvailable = canGeneratePortrait,
) {
  let hostRef: { inference?: AgentInference } | undefined
  const directory = path.join(config.DIR_SKY_LOCAL, AGENTS_FOLDER)
  const maintenance = maintenanceNotices()
  const assisting = new Set<string>()
  // Provisioning can happen after startup. Once identified, a guest cannot become a host
  // because its settings are temporarily missing or its display fields are incomplete.
  let guest = false
  function configuredAgent() {
    const agent = readSkyConfigFile(path.join(config.DIR_SKY_LOCAL, 'config.jsonc'))?.parsed?.agent
    if (agent != null) guest = true
    return agent
  }
  function requireOwner() {
    if (guest || configuredAgent() != null) throw new AgentError('Only the owner’s Sky can create or manage agents.')
  }
  // An existing VM may already be serving pages when the host provisions its identity.
  const identity = (): NotebookAgent | undefined => {
    try {
      const agent = agentIdentity(configuredAgent())
      if (agent)
        return {
          ...agent,
          key: selfKey,
          portraitVersion: agent.hidePortrait ? undefined : portraitVersion(config.DIR_SKY_LOCAL),
        }
    } catch {
      // Keep serving the notebook if the local settings are temporarily unreadable.
      return undefined
    }
  }
  const timezone = async () => config.TIMEZONE || (await readSystemTimezone()) || 'UTC'
  const file = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'agent.json')
  const read = async (key: string) => {
    if (!keyPattern.test(key)) throw new AgentError('Invalid agent name.')
    const roots = config.agentRoots(key)
    await checkFolder(directory)
    await checkFolder(roots.DIR_SKY_LOCAL)
    const info = await lstat(file(roots))
    if (!info.isFile()) throw new AgentError('Restore the original agent.json file before managing this agent.')
    const raw = await readJson<unknown>(file(roots))
    if (!raw) return null
    const record = recordSchema.parse(raw)
    if (record.key !== key) throw new AgentError('The saved agent does not match its folder.')
    // agent.json is written once. Its identity also covers agents created before deletion was available.
    const overrides = await readJson(settingsFile(roots))
    const saved = overrides ? preferences.parse(overrides) : undefined
    const original = migrateBuiltBrief(record.responsibilities)
    return {
      ...record,
      ...saved,
      harness: saved?.harness,
      responsibilities: original?.text ?? record.responsibilities,
      workPolicy: saved?.workPolicy ?? record.workPolicy ?? original?.policy ?? defaultWorkPolicy,
      registration: [info.ino, info.birthtimeMs, record.port].join('-'),
    }
  }
  // Keep the lock outside the removable tree. Even a job status read can create a lock folder.
  function locked<T>(key: string, run: () => Promise<T>) {
    if (!keyPattern.test(key)) throw new AgentError('Invalid agent name.')
    return withProcessLock(path.join(config.DIR_SKY_LOCAL, 'locks', 'agent-' + key), run)
  }
  async function withAgent<T>(key: string, run: (record: RecordData) => Promise<T>, purpose?: 'recoverBeam') {
    requireOwner()
    return locked(key, async () => {
      const record = await read(key).catch((error) => {
        if (missing(error)) return null
        throw error
      })
      if (!record) throw new AgentNotFound('Agent not found. Refresh your list of agents.')
      if (purpose !== 'recoverBeam') {
        // A crashed Beam can leave a maintenance copy in the VM slot. Never auto-start it.
        const interrupted = await lstat(pendingBeamFile(config.agentRoots(key))).catch((error) => {
          if (!missing(error)) throw error
        })
        if (interrupted)
          throw new AgentError(
            'Beam was interrupted. Run sky agent:beam ' + key + ' --recover before managing this VM.',
          )
      }
      return run(record)
    })
  }
  async function registered() {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (missing(error)) return []
      throw error
    })
    return entries.filter((e) => e.isDirectory() && keyPattern.test(e.name)).map((e) => e.name)
  }
  // A rename and a new registration can compete for the same label under different folder locks.
  function withDisplayName<T>(key: string, name: string, save: () => Promise<T>) {
    return withProcessLock(path.join(config.DIR_SKY_LOCAL, 'locks', 'display-names'), async () => {
      const wanted = agentKey(name)
      if (wanted === 'new') throw new AgentError('Choose a name other than New.')
      for (const other of await registered()) {
        if (other === key) continue
        const existing = await read(other).catch(() => null)
        if (other === wanted || (existing && agentKey(existing.name) === wanted))
          throw new AgentError('An agent already uses ' + name + ' as its name or link. Choose another display name.')
      }
      return save()
    })
  }
  function guestSettings(record: z.infer<typeof recordSchema> & { hidePortrait?: boolean }) {
    return {
      name: record.name,
      role: record.role,
      ...(agentKey(record.name) !== record.key && { folder: record.key }),
      ...(record.hidePortrait && { hidePortrait: true }),
      ...(record.plan && { work: record.plan.work }),
      ...(record.workPolicy && { workPolicy: record.workPolicy }),
      ...(record.harness && { harness: record.harness }),
      ...(record.codexModel && { codexModel: record.codexModel }),
      ...(record.codingModel && { codingModel: record.codingModel }),
      ...(record.useForReasoning && { useForReasoning: true }),
    }
  }

  const start = async (
    record: z.infer<typeof recordSchema>,
    action: AgentAction,
    options: Pick<Operation, 'portrait' | 'appearance' | 'recoverBoot'> = {},
  ) => {
    const roots = config.agentRoots(record.key)
    await ensureSoftwareIdle(roots)
    const job = runtime.lifecycle(roots)
    const agent = guestSettings(record)
    const saved = await read(record.key)
    if (!saved) throw new AgentError('Restore the agent registration before managing this VM.')
    if (action !== 'stop') {
      const { policy, savePolicy } = await import('./broker/state.ts')
      const local = roots.DIR_SKY_LOCAL
      await savePolicy(local, await policy(local, saved.registration))
    }
    const active = await job.start({
      registration: saved.registration,
      roots,
      port: record.port,
      timezone: record.timezone,
      action,
      agent,
      ...(record.plan && { resources: record.plan.machine }),
      ...options,
    })
    if (active.input.action !== action)
      throw new AgentError('An operation is already in progress. Wait for it to finish.')
    if (action !== 'stop' && (hostRef?.inference || runtime.onHealthy)) {
      // Once provisioning confirms /health is up, connect shared inference immediately
      // instead of waiting for the periodic scan on first boot.
      void job
        .wait(active.id)
        .then(async () => {
          try {
            await runtime.onHealthy?.(record.key)
          } catch {
            // Leave provisioning success intact if an optional hook fails.
          }
          await hostRef?.inference?.prepareChat(record.key, false)
        })
        .catch(() => {})
    }
    return active.id
  }
  /** Recover a crashed VM or honor a live, idle guest watchdog's one-shot request. */
  async function restart(record: RecordData, binary: string, now: number): Promise<Reachability | undefined> {
    const roots = config.agentRoots(record.key)
    const job = await runtime.lifecycle(roots).status()
    const restarts = await readRestarts(roots)
    // Asking the guest costs less than asking SmolVM, and nearly always settles it.
    if (job?.input.action === 'stop') return 'stopped'
    if (job?.status === 'running') return
    if (await runtime.health(record.port)) return 'online'
    if (restarts.gaveUp) return 'exhausted'
    const machine = runtime.machine(binary, roots)
    const vm = await machine.inspect()
    if (vm?.credentials?.length) return wentDown(job, vm, restarts) ? 'credentials' : undefined
    let recoverBoot: string | undefined
    if (vm?.state === 'running' && job?.status === 'complete') {
      checkMachine(vm, record.port, await mountPaths(roots))
      recoverBoot = await rebootRequest(machine.command)
      if (!recoverBoot || job.input.recoverBoot === recoverBoot || (await taskStatus(roots, 'browser')) === 'running')
        return 'offline'
    } else if (!wentDown(job, vm, restarts)) return vm?.state === 'running' ? 'offline' : 'stopped'
    const step = nextStep(restarts, now)
    if (step === 'wait') return 'offline'
    if (step === 'start') await start(record, 'start', recoverBoot ? { recoverBoot } : {})
    await saveRestarts(
      roots,
      step === 'start' ? { at: [...restarts.at.slice(-1), now] } : { ...restarts, gaveUp: true },
    )
    const { logEvent } = await import('./broker/state.ts')
    await logEvent(
      roots.DIR_SKY_LOCAL,
      'linux',
      'complete',
      recoverBoot
        ? step === 'start'
          ? 'The guest requested a VM restart after two unsuccessful service restarts. Sky queued the restart.'
          : 'The guest requested a VM restart. Sky reached the limit of two restarts in an hour.'
        : step === 'start'
          ? 'The VM went down. Sky started it again.'
          : 'Two restarts within an hour didn’t bring the VM back for good. Sky left it stopped.',
    )
    return step === 'start' ? 'offline' : 'exhausted'
  }
  async function assist(record: RecordData, binary: string, item: Incident, inference: AgentInference) {
    const { key, registration } = record
    const roots = config.agentRoots(key)
    // Recheck after inference. A stop, replacement, pause or finished operation invalidates the repair.
    const visit = async (step: Parameters<typeof rescueRequest>[2], version?: string) =>
      withAgent(key, async (current) => {
        if (current.registration !== registration || current.revision !== record.revision) return null
        const job = await runtime.lifecycle(roots).status()
        if (
          job?.status !== 'complete' ||
          job.input.action === 'stop' ||
          (await taskStatus(roots, 'browser')) === 'running'
        )
          return null
        const machine = runtime.machine(binary, roots)
        const vm = await machine.inspect()
        if (vm?.state !== 'running' || vm.credentials?.length) return null
        checkMachine(vm, current.port, await mountPaths(roots))
        const saved = await rescueRequest(machine.command, item.id, step, version)
        if (saved && step === 'reconnect') inference.repair(key, saved)
        return saved
      })
    await recoverOnHost(
      { local: roots.DIR_SKY_LOCAL, registration, item },
      {
        minutes: record.plan?.work.minutes,
        async inspect() {
          const probe = await visit('inspect')
          if (!probe) return null
          const access = await inference.settings(key)
          return {
            ...probe,
            shared: access.enabled,
            connected: access.connected,
            codex: record.harness === 'codex',
            codexConnected: !!access.codexConnected,
            limitReached: access.dailyRequests !== undefined && access.usage.requests >= access.dailyRequests,
          }
        },
        apply: async (action, observed) => !!(await visit(action, observed.version)),
      },
      runtime.diagnoseRecovery,
    )
  }
  async function waitForSetup(key: string, id: string) {
    const roots = config.agentRoots(key)
    // Provisioning registers the optional workers before it finishes. Check them only
    // after that handoff, holding the agent lock for each read but never across a wait.
    for (;;) {
      const pending = await withAgent(key, async () => {
        const job = await runtime.lifecycle(roots).status()
        if (job?.id !== id) return false
        if (job.status === 'running') return true
        if (job.input.portrait && (await taskStatus(roots, 'portrait')) === 'running') return true
        return (await taskStatus(roots, 'browser')) === 'running'
      })
      if (!pending) return
      await delay(500)
    }
  }
  async function summary(record: RecordData, binary: string | null, details = false): Promise<AgentSummary> {
    const roots = config.agentRoots(record.key)
    const version = record.hidePortrait ? undefined : portraitVersion(roots.DIR_SKY_LOCAL)
    const job = await runtime.lifecycle(roots).status()
    const extra: Pick<AgentSummary, 'portraitPending' | 'browserSetup' | 'actual' | 'unresponsive'> = {}
    if (details && !record.hidePortrait && record.portraitRequested && version === undefined) {
      const photo = await taskStatus(roots, 'portrait')
      if (photo === 'running' || (!photo && job?.status === 'running' && job.input.portrait))
        extra.portraitPending = true
    }
    if (details) {
      const browser = await browserMode(roots)
      if (browser && browser !== 'ready')
        extra.browserSetup = (await taskStatus(roots, 'browser')) === 'running' ? 'installing' : 'failed'
    }
    let credentials: string[] = []
    const restarts = await readRestarts(roots)
    const result = (status: AgentSummary['status'], message: string) => ({
      ...record,
      ...extra,
      ...(details && maintenance.items(record)?.length && { maintenance: maintenance.items(record) }),
      ...(record.hidePortrait && { portraitRequested: false }),
      ...(credentials.length && {
        hasCredentialBindings: true,
        removeCredentials: `smolvm --state-dir '${stateDir(roots)}' machine credentials remove --name ${vmName} ${credentials.join(' ')}`,
      }),
      portraitVersion: version,
      status,
      message,
    })
    if (!binary) return result('failed', 'Install SmolVM on this machine to manage this agent.')
    if (job?.status === 'running') {
      if (job.input.action === 'stop') return result('stopping', 'Stopping the virtual machine')
      return result(
        job.input.action === 'restart' ? 'restarting' : 'starting',
        (await readJson<string>(stageFile(roots))) || 'Preparing the virtual machine',
      )
    }
    const vm = await runtime
      .machine(binary, roots)
      .inspect()
      .catch(() => null)
    if (vm && details) extra.actual = actualResources(vm)
    credentials = vm?.credentials?.map(({ name }) => name) ?? []
    if (vm?.state === 'running') {
      try {
        checkMachine(vm, record.port, await mountPaths(roots))
      } catch {
        return result(
          'failed',
          'The VM folders or port no longer match this agent. Stop it and restore the original configuration.',
        )
      }
      const state = await runtime.health(record.port)
      if (state)
        return {
          ...result(
            state,
            state === 'running' ? 'Sky is running' : 'Sky needs attention. Open the notebook to review the issue.',
          ),
          ...(job?.status === 'failed' && job.input.action === 'restart' && { restartError: job.error }),
          ...(restarts.at.length && { restarted: restarts.at.at(-1) }),
        }
      // An interrupted installation can resume in place through Retry setup.
      if (job?.status !== 'failed' || job.input.action === 'restart') extra.unresponsive = true
    }
    if (wentDown(job, vm, restarts)) {
      const down = (status: AgentSummary['status'], message: string) => ({ ...result(status, message), down: true })
      if (credentials.length) return down('failed', 'The VM went down, and Sky can’t start it yet.')
      if (restarts.gaveUp)
        return down(
          'failed',
          'The VM went down, and two restarts within an hour didn’t bring it back for good.' +
            (job?.status === 'failed' ? ' ' + job.error : ''),
        )
      return down('stopped', 'The VM went down. Sky starts it again within five minutes.')
    }
    if (job?.status === 'failed')
      return result('failed', ((await readJson<string>(stageFile(roots))) || 'Setup') + ' failed. ' + job.error)
    if (vm === null) return result('failed', 'Could not read the VM state. Check SmolVM and retry.')
    if (extra.unresponsive)
      return result('failed', 'The VM is running but Sky did not answer. Restart the agent to try again.')
    return result('stopped', 'The notebook is saved. Start this agent to reopen it.')
  }
  function matching(record: RecordData, input: z.infer<typeof profileVersion>) {
    if (record.registration !== input.registration || (record.revision ?? 0) !== input.revision)
      throw new AgentError('This profile has changed. Reopen it and review the latest settings before continuing.')
  }
  async function verified(record: RecordData) {
    const roots = config.agentRoots(record.key)
    const binary = await runtime.findSmolvm()
    if (!binary) throw new AgentError('Install SmolVM to check this agent’s machine.')
    const vm = runtime.machine(binary, roots)
    const current = await vm.inspect()
    if (current) checkMachine(current, record.port, await mountPaths(roots))
    return { roots, vm, current }
  }
  const workspace = {
    async calendars(key: string, edit?: CalendarEdit) {
      const { calendarGrants, discoverOwnerCalendars, ownerDirectory } = await import('./calendars.ts')
      const registration = await withAgent(key, async (record) => record.registration)
      if (edit && edit.registration !== registration) throw new AgentError('This agent changed. Refresh Resources.')
      const directory =
        edit?.access === 'off'
          ? { calendars: [], warnings: [] }
          : await ownerDirectory(runtime.calendars ?? discoverOwnerCalendars)
      return withAgent(key, async (record) => {
        if (record.registration !== registration) throw new AgentError('This agent changed. Refresh Resources.')
        const grants = await calendarGrants(config.agentRoots(key).DIR_SKY_LOCAL, registration, directory, edit)
        return { ...directory, registration, grants }
      })
    },
    async pickFolder() {
      requireOwner()
      const { pickFolder } = await import('./folders/owner.ts')
      return pickFolder(config.DIR_SKY_LOCAL, config.agentRoots(selfKey))
    },
    async folders(key: string, command?: FolderCommand) {
      const { manageFolders } = await import('./folders/owner.ts')
      return withAgent(key, async (record) =>
        manageFolders(config.DIR_SKY_LOCAL, config.agentRoots(key), record.registration, command),
      )
    },
    async lessons(key: string, command?: LessonCommand) {
      const { applyAgentLessonCommand, readAgentLessonsDocument } = await import('./lessons.ts')
      return withAgent(key, async (record) => {
        const roots = config.agentRoots(key)
        if (!command) return readAgentLessonsDocument(roots.DIR_BASE)
        if (record.registration !== command.registration)
          throw new AgentError('This agent has changed. Refresh settings before editing lessons.')
        return applyAgentLessonCommand(roots.DIR_BASE, command)
      })
    },
    async reportPhoto(key: string, folder: string, path: string) {
      const { reportPhoto } = await import('./folders/owner.ts')
      return withAgent(key, (record) =>
        reportPhoto(config.agentRoots(key).DIR_SKY_LOCAL, record.registration, folder, path),
      )
    },
    async repositories(key: string, input?: RepositoryAction) {
      return withAgent(key, async (record) => {
        const local = config.agentRoots(key).DIR_SKY_LOCAL
        if (!input || input.action === 'disconnect') return repositories(local, record.registration, undefined, input)
        const { vm, current } = await verified(record)
        return repositories(local, record.registration, current?.state === 'running' ? vm.command : undefined, input)
      })
    },
    async sample(key: string) {
      const vm = await withAgent(key, async (record) => {
        const { vm, current } = await verified(record)
        if (current?.state !== 'running') throw new AgentError('Start this agent to check its resource usage.')
        return vm
      })
      return sampleMachine(vm.command)
    },
    async preview(key: string, input: z.infer<typeof portraitPreview>) {
      await withAgent(key, async (record) => matching(record, input))
      if (!(await portraitAvailable()))
        throw new AgentError('Connect OpenAI in Settings → Connections to generate a photo. You can also upload one.')
      const { renderPortrait } = await import('./generatePortrait.ts')
      try {
        return (await renderPortrait(input)).toString('base64')
      } catch {
        throw new AgentError(
          'Could not generate a photo. Check OpenAI in Connections. Your current photo is unchanged.',
        )
      }
    },
    async edit(key: string, change: z.infer<typeof profileEdit>, trash: (source: string) => Promise<string>) {
      const input = profileEdit.parse(change)
      return withAgent(key, async (record) => {
        matching(record, input)
        const { roots, vm, current } = await verified(record)
        if (
          (await runtime.lifecycle(roots).status())?.status === 'running' ||
          (await taskStatus(roots, 'portrait')) === 'running'
        )
          throw new AgentError('Setup is still in progress. Wait for it to finish before editing this profile.')
        const save = async () => {
          const next = preferences.parse({
            name: record.name,
            role: record.role,
            plan: record.plan,
            harness: record.harness,
            workPolicy: record.workPolicy,
            revision: input.revision + 1,
            hidePortrait: record.hidePortrait,
          })
          if (input.action === 'harness') next.harness = input.harness
          else if (input.action === 'workPolicy') next.workPolicy = input.workPolicy
          else if (input.action === 'resources') {
            const actual = current && actualResources(current)
            if (current && !actual)
              throw new AgentError('Could not read the current disk sizes. Check SmolVM before resizing.')
            if (actual && (input.plan.machine.storage < actual.storage || input.plan.machine.overlay < actual.overlay))
              throw new AgentError(
                'Storage and overlay disks can only grow. Keep the current disk sizes or choose larger ones.',
              )
            next.plan = input.plan
          } else {
            next.name = input.name
            next.role = input.role
            if (input.photo !== undefined) {
              const bytes = input.photo === null ? null : Buffer.from(input.photo, 'base64')
              if (bytes && !validPortrait(bytes))
                throw new AgentError('Choose a PNG photo up to 8 MB and 10 megapixels. The current photo is unchanged.')
              await replacePortrait(roots.DIR_SKY_LOCAL, bytes, trash)
              next.hidePortrait = !bytes
            }
          }
          await writeJson(settingsFile(roots), next, 2)
          if (input.action === 'harness') hostRef?.inference?.harnessChanged(key)
          return next
        }
        const next =
          input.action === 'identity' && input.name !== record.name
            ? await withDisplayName(key, input.name, save)
            : await save()
        if (current?.state === 'running') {
          try {
            await vm.install('identity', record.timezone, guestSettings({ ...record, ...next }))
            if (input.action === 'identity' && input.photo) await copyPortrait(roots, vm.command)
          } catch {
            return { pending: true }
          }
        }
        return { pending: current?.state !== 'running' }
      })
    },
  }
  const host = {
    workspace,
    identity,
    requireOwner,
    withAgent,
    async prepare() {
      requireOwner()
      if (await runtime.findSmolvm()) await warmImage(config.DIR_SKY_LOCAL)
    },
    async assignmentPort(key: string, registration?: string) {
      const agent = await withAgent(key, async (record) => {
        if (registration && registration !== record.registration) throw new AgentError('The agent has changed.')
        return summary(record, await runtime.findSmolvm())
      })
      if (agent.status !== 'running' && agent.status !== 'degraded') throw new AgentError(agent.message)
      return agent.port
    },
    async portrait(key: string) {
      if (key === selfKey) return identity()?.portraitVersion !== undefined ? readPortrait(config.DIR_SKY_LOCAL) : null
      requireOwner()
      const agent = await read(key).catch(() => null)
      if (!agent || agent.hidePortrait) return null
      return readPortrait(config.agentRoots(key).DIR_SKY_LOCAL)
    },
    async list(): Promise<AgentsReport> {
      requireOwner()
      const binary = await runtime.findSmolvm()
      const problems: string[] = []
      const rows = await Promise.all(
        (await registered()).map(async (name) => {
          try {
            return await withAgent(name, (record) => summary(record, binary, true))
          } catch (error) {
            if (error instanceof AgentNotFound) return null
            problems.push('Could not load ' + name + '. Check its local agent.json and folder permissions.')
            return null
          }
        }),
      )
      const agents = rows.filter((a): a is AgentSummary => a !== null)
      return {
        agents,
        problems,
        available: !!binary,
        timezone: await timezone(),
        codingModels: await codingModels(),
        codexModels: await codingModels(true),
      }
    },
    async create(input: AgentBrief, setup?: AgentSetup, photo?: Buffer) {
      requireOwner()
      const brief = agentBrief.parse(input)
      if (photo && !validPortrait(photo))
        throw new AgentError('Couldn’t read the profile photo. Upload it again or remove it before creating the agent.')
      if (
        setup?.harness === 'codex' &&
        (setup.codingModel ||
          setup.useForReasoning ||
          (setup.codexModel && !(await codingModels(true)).some(({ value }) => value === setup.codexModel)))
      )
        throw new AgentError('Choose a standard OpenAI preset for Codex. Reasoning uses its own model.')
      if (setup?.codingModel && !(await codingModels()).some((model) => model.value === setup.codingModel))
        throw new AgentError('Choose an available coding model before creating this agent.')
      const plan = setup?.plan && planSchema.parse(setup.plan)
      const key = agentKey(brief.name)
      if (!(await runtime.findSmolvm()))
        throw new AgentError('Install SmolVM on the Sky host before creating an agent.')
      const roots = config.agentRoots(key)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await checkFolder(directory)
      return locked(key, () =>
        withDisplayName(key, brief.name, async () => {
          if (new Set(Object.values(roots)).size !== 3)
            throw new AgentError('Set separate notebook, data and runtime directories before creating an agent.')
          for (const dir of Object.values(roots)) {
            if (dir.includes(':')) throw new AgentError('Choose Sky directories without colons for SmolVM.')
            await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 })
            await checkFolder(path.dirname(dir))
            const occupied = await readdir(path.dirname(dir))
            if (occupied.some((name) => name.toLowerCase() === key))
              throw new AgentError('An agent or folder named ' + brief.name + ' already exists. Choose another name.')
          }
          const folders = setup?.folders?.length
            ? await (await import('./folders/owner.ts')).prepareLinks(config.DIR_SKY_LOCAL, roots, setup.folders)
            : []
          // A missing image connection must never block creation or trigger retries at startup.
          const portrait = !photo && setup?.portrait && (await portraitAvailable().catch(() => false))
          const record = {
            ...brief,
            workPolicy: WorkPolicy.parse(setup?.workPolicy ?? defaultWorkPolicy),
            ...(plan && { plan }),
            ...(setup?.harness === 'codex' && {
              harness: 'codex' as const,
              ...(setup.codexModel && { codexModel: setup.codexModel }),
            }),
            ...(setup?.codingModel && { codingModel: setup.codingModel }),
            ...(setup?.codingModel && setup.useForReasoning && { useForReasoning: true }),
            key,
            port: await choosePort(),
            timezone: await timezone(),
            ...(portrait && { portraitRequested: true }),
          }
          for (const dir of Object.values(roots)) await mkdir(dir, { mode: 0o700 })
          await mountPaths(roots)
          await mkdir(path.join(roots.DIR_BASE, 'me'), { mode: 0o700 })
          await writeFile(path.join(roots.DIR_BASE, 'me', 'about.md'), profile(brief), { flag: 'wx', mode: 0o600 })
          if (photo) await writeFile(portraitPath(roots.DIR_SKY_LOCAL), photo, { flag: 'wx', mode: 0o600 })
          if (setup?.models) {
            // Seed the same host-only ledger Profile uses, before the new VM can connect.
            const { ledger } = await import('./inference/manager.ts')
            await ledger(roots.DIR_SKY_LOCAL).save({ ...setup.models, enabled: setup.models.enabled ?? true })
          }
          // Keep the grant only in mutable, host-owned preferences. Losing preferences must revoke access.
          const { harness: initialHarness, ...registration } = record
          if (initialHarness)
            await writeJson(
              settingsFile(roots),
              { name: brief.name, role: brief.role, harness: initialHarness, revision: 0 },
              2,
            )
          await writeJson(file(roots), registration, 2)
          if (folders.length) {
            const saved = await read(key)
            if (!saved) throw new AgentError('Could not verify the agent before linking folders.')
            const { linkFolders } = await import('./folders/owner.ts')
            const { policy } = await import('./broker/state.ts')
            const local = roots.DIR_SKY_LOCAL
            await linkFolders(config.DIR_SKY_LOCAL, local, await policy(local, saved.registration), folders)
          }
          const id = await start(record, 'start', portrait ? { portrait, appearance: setup?.appearance } : {})
          return { key, waitForSetup: () => waitForSetup(key, id) }
        }),
      )
    },
    async control(key: string, action: AgentAction, version?: z.infer<typeof profileVersion>) {
      await withAgent(key, async (record) => {
        if (action === 'restart') {
          if (!version) throw new AgentError('Refresh the agent and confirm the restart again.')
          matching(record, version)
          const roots = config.agentRoots(key)
          if (
            (await runtime.lifecycle(roots).status())?.status === 'running' ||
            (await taskStatus(roots, 'browser')) === 'running'
          )
            throw new AgentError('Wait for the current operation to finish before restarting ' + record.name + '.')
          const { current } = await verified(record)
          if (current?.state !== 'running')
            throw new AgentError(record.name + ' is no longer running. Refresh and choose Start agent if needed.')
          if (current.credentials?.length)
            throw new AgentError('Remove direct SmolVM credentials before restarting ' + record.name + '.')
        }
        await start(record, action)
        await clearRestarts(config.agentRoots(key))
        if (action === 'stop') await maintenance.stopped(key, config.agentRoots(key).DIR_SKY_LOCAL).catch(() => {})
      })
    },
    /** Bring back the VMs that went down by themselves. After a restart of the Mac, that is every running agent. */
    async keepRunning(now = epochMillisecondsNow(), pull?: ReadMaintenance, sync?: Involvement['sync']) {
      requireOwner()
      const binary = await runtime.findSmolvm()
      if (!binary) return
      const keys = await registered()
      maintenance.retain(keys)
      for (const key of keys) {
        let startRepair: (() => Promise<void>) | undefined
        await withAgent(key, async (record) => {
          const state = await restart(record, binary, now)
          if (state === 'online') void hostRef?.inference?.prepareChat(record.key, false).catch(() => {})
          if (!state || !pull) return
          const roots = config.agentRoots(key)
          await maintenance.refresh(
            record,
            roots.DIR_SKY_LOCAL,
            now,
            state,
            async () => {
              const vm = await runtime.machine(binary, roots).inspect()
              if (vm?.state !== 'running') return
              checkMachine(vm, record.port, await mountPaths(roots))
              const report = await pull(record.port, key)
              // Proposals have their own bounded channel. A failed exchange is not an outage.
              if (report?.agent === key && sync) await sync(record).catch(() => {})
              return report
            },
            async (item) => {
              const inference = hostRef?.inference
              if (!inference) return
              const phase = await hostPhase(
                { local: roots.DIR_SKY_LOCAL, registration: record.registration, item },
                now,
              )
              if (phase) return phase
              if (!startRepair && !assisting.has(key)) startRepair = () => assist(record, binary, item, inference)
              return 'queued'
            },
          )
        }).catch(() => {})
        if (startRepair) {
          assisting.add(key)
          void startRepair()
            .catch(() => {})
            .finally(() => assisting.delete(key))
        }
      }
    },
    async remove(key: string, registration: string, move: (roots: Roots) => Promise<void>) {
      await withAgent(key, async (record) => {
        if (record.registration !== registration)
          throw new AgentError('This agent has changed. Refresh your list and review the agent before deleting it.')
        const roots = config.agentRoots(key)
        await ensureSoftwareIdle(roots)
        const job = await runtime.lifecycle(roots).status()
        if (job?.status === 'running')
          throw new AgentError(record.name + ' is still starting or stopping. Wait for that to finish and retry.')
        const mounts = await mountPaths(roots).catch(() => {
          throw new AgentError('Restore the original notebook and data folders for ' + record.name + ' and retry.')
        })
        const state = await lstat(stateDir(roots)).catch((error) => {
          if (missing(error)) return null
          throw error
        })
        if (state) {
          if (!state.isDirectory())
            throw new AgentError('Restore the original VM folder for ' + record.name + ' and retry.')
          const binary = await runtime.findSmolvm()
          if (!binary) throw new AgentError('Install SmolVM so Sky can verify that ' + record.name + ' has stopped.')
          const vm = runtime.machine(binary, roots)
          try {
            const current = await vm.inspect()
            if (current) {
              checkMachine(current, record.port, mounts)
              if (current.state !== 'stopped' && current.state !== 'created') await stopMachine(vm)
            }
          } catch {
            throw new AgentError(
              'Sky couldn’t verify and stop ' +
                record.name +
                '’s VM. Check its folders and port in SmolVM, then retry.',
            )
          }
        }
        const active = await finishBackground(roots)
        if (active) {
          const task = active === 'browser' ? 'browser setup' : 'photo generation'
          throw new AgentError(
            record.name + ' has stopped, but ' + task + ' is still finishing. Wait a moment and retry.',
          )
        }
        if (state) {
          try {
            await verifyDisksClosed(stateDir(roots))
          } catch (error) {
            const reason =
              error instanceof Error && !('code' in error)
                ? error.message
                : 'Check permissions on the VM folder and retry.'
            throw new AgentError('Sky couldn’t move ' + record.name + ' to Trash. ' + reason, { cause: error })
          }
        }
        const { removeWithLinksRevoked } = await import('./folders/owner.ts')
        await removeWithLinksRevoked(roots.DIR_SKY_LOCAL, registration, () => move(roots))
        maintenance.remove(key)
      })
    },
  }
  hostRef = host as { inference?: AgentInference }
  return host
}
export type AgentsHost = Omit<ReturnType<typeof createAgentsHost>, 'workspace'> & {
  involvement?: Involvement
  requests?: GuestRequests
  maintenance?: (agent: string) => Promise<MaintenanceReport>
  reviewUpdate?: (agent: string, id: string, input?: UpdateAnswer) => Promise<UpdateReview | undefined>
  workspace?: ReturnType<typeof createAgentsHost>['workspace']
  broker?: BrokerManager
  software?: AgentSoftware
  inference?: AgentInference
  heartbeat?: () => Promise<Heartbeat | undefined>
}
