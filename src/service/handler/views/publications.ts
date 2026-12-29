import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import { AppSlug, appSummary, compileAppPayload, HostedApp, SkyAppRecord, type SkyAppSummary } from '#lib/views/apps.ts'
import { compileView } from '#lib/views/compile.ts'
import { agentApp, agentApps } from '../agents/bridge.ts'
import { workspacePreviews } from '../agents/workspacePhotos.ts'
import { appChoices } from './choices.ts'

type Copy = { app: SkyAppRecord | HostedApp }
type Owner = Pick<AgentSummary, 'key' | 'registration'>
type Publication = Copy & { offline: boolean; port?: number }
const online = (agent: AgentSummary) => agent.status === 'running' || agent.status === 'degraded'

// A publication belongs to one registration. A VM restart or a partial list isn't a deletion.
// Persist static content only. Photos and datasets require a fresh grant check on every open.
export function agentPublications(root: string, host: AgentsHost) {
  const choices = appChoices(join(root, 'choices'), host)
  const folder = ({ key, registration }: Owner) => join(root, 'publications', hash(JSON.stringify([key, registration])))
  const path = (owner: Owner, slug: string) => join(folder(owner), AppSlug.parse(slug) + '.json')
  const updating = new Map<string, Promise<Publication | null>>()
  const syncing = new Map<string, Promise<void>>()
  async function saved(owner: Owner, slug: string) {
    try {
      const raw = await readOptional(path(owner, slug))
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (parsed?.server) {
        const app = HostedApp.parse(parsed)
        if (app.slug === slug) return { app }
        return
      }
      const value = { app: SkyAppRecord.parse(parsed) }
      if (value.app.ownerKey === owner.key && value.app.source === 'agent' && value.app.slug === slug) return value
    } catch {
      return
    }
  }
  function decisions(owner: Owner, app: Copy['app']) {
    if ('server' in app || !app.work) return
    return choices({ ...owner, slug: app.slug, workId: app.work.id })
  }
  // A snapshot choice may have been accepted offline just before the agent switched this URL to a server.
  // Retry the original receipt without granting the server a way to record new choices on the owner's behalf.
  function deliver(owner: Owner, app: Copy['app']) {
    const workId = 'server' in app ? app.workId : app.work?.id
    if (workId) return choices({ ...owner, slug: app.slug, workId }).state(true)
  }
  async function read(owner: Owner, slug: string, known?: Copy): Promise<Publication | null> {
    const file = path(owner, slug)
    const inflight = updating.get(file)
    if (inflight) return inflight
    const operation = (async () => {
      const prior = known ?? (await saved(owner, slug))
      const last = prior ? { ...prior, offline: true } : null
      const current = await agentApp(host, owner.key, slug, owner.registration).catch(() => undefined)
      if (!current) return last
      const app = current.app
      if (!('server' in app) && !(await compileView(app.code)).ok) return last
      if (!prior || prior.app.revision !== app.revision || prior.app.updatedAt !== app.updatedAt)
        await atomicWrite(file, JSON.stringify(app), { sync: true })
      return { app, offline: false, port: current.port }
    })().finally(() => updating.delete(file))
    updating.set(file, operation)
    return operation
  }
  async function local(owner: Owner) {
    const entries = await readdir(folder(owner)).catch(() => [])
    const result = new Map<string, Copy>()
    for (const name of entries) {
      if (!name.endsWith('.json')) continue
      const slug = name.slice(0, -5)
      if (!AppSlug.safeParse(slug).success) continue
      const prior = await saved(owner, slug)
      if (prior) result.set(slug, prior)
    }
    return result
  }
  async function fetchList(agent: AgentSummary) {
    if (!online(agent)) return null
    return agentApps(host, agent.key, agent.registration).catch(() => null)
  }
  function synchronize(agent: AgentSummary, publications: Pick<SkyAppSummary, 'slug' | 'revision' | 'updatedAt'>[]) {
    if (!online(agent) || !publications.length) return
    const id = folder(agent)
    if (syncing.has(id)) return
    const operation = (async () => {
      for (const summary of publications) {
        const prior = await saved(agent, summary.slug)
        const fresh = prior && prior.app.revision === summary.revision && prior.app.updatedAt === summary.updatedAt
        const publication = fresh ? prior : await read(agent, summary.slug, prior)
        if (publication) await deliver(agent, publication.app)
      }
    })()
      .catch(() => {})
      .finally(() => syncing.delete(id))
    syncing.set(id, operation)
  }
  async function list(agent: AgentSummary) {
    const [existing, live] = await Promise.all([local(agent), fetchList(agent)])
    const summaries = new Map<string, SkyAppSummary>()
    for (const [slug, { app }] of existing) {
      if ('server' in app) {
        if (!live) summaries.set(slug, { ...app, server: 'offline', offline: true })
      } else summaries.set(slug, { ...appSummary(app), offline: true })
    }
    for (const item of live?.apps ?? []) {
      summaries.set(item.slug, item)
      // A stopped VM has no page to render. Remember only the name and identity for the offline entry.
      if (item.server && item.revision !== existing.get(item.slug)?.app.revision) {
        const description = HostedApp.safeParse(item)
        if (description.success)
          await atomicWrite(path(agent, item.slug), JSON.stringify(description.data), { sync: true })
      }
    }
    if (live) synchronize(agent, live.apps)
    return {
      incomplete: !live,
      items: [...summaries.values()].map(
        (item): SkyAppSummary => ({ ...item, ownerKey: agent.key, ownerName: agent.name, origin: 'agent' }),
      ),
    }
  }
  async function identify(key: string) {
    return host.withAgent(key, async (agent) => ({ key, registration: agent.registration })).catch(() => undefined)
  }
  async function open(key: string, slug: string) {
    const owner = await identify(key)
    if (!owner) return
    const publication = await read(owner, slug)
    if (!publication) return
    if (!publication.offline && 'server' in publication.app) void deliver(owner, publication.app)?.catch(() => {})
    return { ...publication, owner }
  }
  async function compile(key: string, slug: string) {
    const publication = await open(key, slug)
    if (!publication) return
    const { app, offline, owner } = publication
    if ('server' in app) return
    const { registration } = owner
    const compiled = await compileAppPayload(
      app,
      host.workspace ? (folder, file) => host.workspace!.reportPhoto(key, folder, file) : undefined,
      host.broker ? (query) => host.broker!.datasetView(key, registration, query) : undefined,
    )
    if (!compiled.ok) return compiled
    const previews = offline
      ? {}
      : await workspacePreviews(host, key, { slug, revision: app.revision }, app.work?.workspacePhotos, registration)
    const state = await decisions(owner, app)?.state()
    return {
      ...compiled,
      payload: {
        ...compiled.payload,
        photos: { ...compiled.payload.photos, ...previews },
        offline,
        ...(app.work && { feedback: { registration, revision: app.revision, workId: app.work.id, state, offline } }),
      },
    }
  }
  return { open, list, compile, identify, decisions, saved, synchronize }
}
