import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { logEvent } from '../broker/state.ts'
import type { Roots } from '../runtime.ts'
import {
  pendingReviews,
  settings,
  type Entry,
  type Inventory,
  type Kind,
  type Source,
  type RuntimeVersions,
  type Settings,
  type SoftwareReport,
} from './policy.ts'

export type Task = {
  roots: Roots
  port: number
  registration: string
  entry: Entry
  access: Settings['install']
  approved?: Entry
}
export type Result = {
  entry: Entry
  inventory?: Inventory
  versions?: RuntimeVersions
  tools?: SoftwareReport['tools']
}
type State = Omit<SoftwareReport, 'running' | 'connected'> & { lastJob?: string }
const dir = (roots: Roots) => join(roots.DIR_SKY_LOCAL, 'software')
export const jobs = (roots: Roots) =>
  createProcessJob<Task, Result>({
    dir: join(dir(roots), 'jobs'),
    module: new URL('./worker.ts', import.meta.url),
    isolatedEnv: true,
  })
export const now = epochMillisecondsNow
export const progressFile = (roots: Roots) => join(dir(roots), 'progress.json')
const historyFile = (roots: Roots, id: string) => join(dir(roots), 'history', id + '.json')
export const remember = (roots: Roots, event: Entry) => writeJson(historyFile(roots, event.id), event)
export const save = (roots: Roots, state: State) => writeJson(join(dir(roots), 'state.json'), state)

export function entry(kind: Kind, packages: string[], source: Source = kind === 'tools' ? 'flox' : 'ubuntu'): Entry {
  return {
    id: randomUUID(),
    at: now(),
    kind,
    source,
    packages,
    changes: [],
    status: 'failed',
    message: 'The software worker was interrupted. Check the installed packages and retry.',
  }
}

export async function beginInstallation(
  roots: Roots,
  event: Entry,
  permission: string,
  actor: 'agent' | 'system' | 'owner',
) {
  const facts = {
    trace: event.reviewed ?? event.id,
    actor,
    operation: event.kind,
    permission,
    packages: event.packages,
    approval: event.reviewed,
  }
  if (event.reviewed)
    await logEvent(roots.DIR_SKY_LOCAL, 'software', 'allowed', 'Owner approved package changes', event.reviewed, {
      ...facts,
      operation: 'approve',
      evidence: 'confirmed',
    })
  await logEvent(roots.DIR_SKY_LOCAL, 'software', 'started', activityLabel(event), event.id, facts)
}

// All callers hold the registration lock. Reconcile before reserving another job so a service
// restart or lost client cannot erase the outcome. Full run records stay outside both mounts.
export async function reconcile(roots: Roots, registration: string) {
  const state =
    (await readJson<State>(join(dir(roots), 'state.json'))) ??
    ({
      registration,
      settings: { install: 'automatic', maintenance: true },
      history: [],
    } as State)
  if (state.registration !== registration) throw new Error('The software history belongs to a different registration.')
  settings.parse(state.settings)
  const job = await jobs(roots).status()
  if (!job || job.id === state.lastJob) return { state }
  if (job.input.registration !== registration) throw new Error('The software job belongs to a different registration.')
  const progress = await readJson<{ id: string; message: string }>(progressFile(roots))
  if (job.status === 'running')
    return { state, running: progress?.id === job.input.entry.id ? progress.message : 'Starting software worker' }
  const result = job.result
  const done = result?.entry ?? {
    ...((await readJson<Entry>(historyFile(roots, job.input.entry.id))) ?? job.input.entry),
    status: 'failed' as const,
    message: job.error ?? job.input.entry.message,
  }
  if (result?.inventory) state.inventory = result.inventory
  if (result?.versions) state.versions = result.versions
  if (result?.tools) state.tools = result.tools
  if (done.kind === 'tools' && done.status === 'complete') state.toolsChecked = done.at
  if ((done.kind === 'weekly' || done.kind === 'security') && done.status === 'complete') {
    state.daily = done.at
    if (done.kind === 'weekly') state.weekly = done.at
  }
  state.lastJob = job.id
  await record(roots, state, done)
  return { state }
}

function activityLabel(event: Entry) {
  const target = event.source === 'flox' ? 'Flox' : 'Ubuntu'
  return event.kind + ' · ' + target + ' · ' + (event.packages.join(', ') || 'maintenance')
}

export async function record(roots: Roots, state: State, event: Entry) {
  await remember(roots, event)
  await logEvent(roots.DIR_SKY_LOCAL, 'software', event.status, activityLabel(event), event.id, {
    trace: event.reviewed ?? event.id,
    operation: event.kind,
    actor: event.reviewed ? 'owner' : event.kind === 'install' ? 'agent' : 'system',
    approval: event.reviewed ?? (event.status === 'review' ? event.id : undefined),
    packages: event.packages.slice(0, 32).map((p) => p.slice(0, 128)),
    evidence: event.status === 'failed' ? 'unconfirmed' : event.status === 'complete' ? 'reported' : 'confirmed',
  })
  const history = [event, ...state.history]
  const pending = new Set(pendingReviews(history))
  state.history = history.filter((item, index) => index < 50 || pending.has(item))
  await save(roots, state)
}
