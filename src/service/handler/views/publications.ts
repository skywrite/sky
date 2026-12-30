import { join } from 'node:path'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { AgentAppsReport, type HostedApp, type SkyAppSummary } from '#lib/views/apps.ts'
import { agentApp, agentApps } from '../agents/bridge.ts'
import { drainLegacyChoices } from './choices.ts'

type Owner = Pick<AgentSummary, 'key' | 'registration'>

// Remember names for a stopped VM. Only a live lookup can issue a frame ticket.
// A successful listing (including an empty one) replaces the entire registration's directory.
export function agentPublications(root: string, host: AgentsHost) {
  const drain = drainLegacyChoices(join(root, 'choices'), host)
  const file = ({ key, registration }: Owner) =>
    join(root, 'servers', hash(JSON.stringify([key, registration])) + '.json')
  function recover(owner: Owner, app: HostedApp) {
    if (app.workId)
      void drain({ key: owner.key, registration: owner.registration, slug: app.slug, workId: app.workId }).catch(
        () => {},
      )
  }
  async function remembered(owner: Owner): Promise<HostedApp[]> {
    try {
      const raw = await readOptional(file(owner))
      return raw ? AgentAppsReport.shape.apps.parse(JSON.parse(raw)) : []
    } catch {
      return []
    }
  }
  async function remember(owner: Owner, current: HostedApp[] | HostedApp) {
    const path = file(owner)
    await withLock(path + '.lock', async () => {
      const previous = await remembered(owner)
      const items = Array.isArray(current)
        ? current
        : [current, ...previous.filter((app) => app.slug !== current.slug)].slice(0, 60)
      if (JSON.stringify(items) !== JSON.stringify(previous)) await atomicWrite(path, JSON.stringify(items))
    }).catch(() => {}) // An offline label must never prevent a live launch.
  }
  async function list(agent: AgentSummary) {
    const live =
      agent.status === 'running' || agent.status === 'degraded'
        ? await agentApps(host, agent.key, agent.registration).catch(() => undefined)
        : undefined
    if (live) {
      for (const app of live.apps) recover(agent, app)
      await remember(agent, live.apps)
    }
    const apps = live?.apps ?? (await remembered(agent))
    return {
      incomplete: !live,
      items: apps.map(
        (app): SkyAppSummary => ({
          ...app,
          ownerKey: agent.key,
          ownerName: agent.name,
          origin: 'agent',
          ...(!live && { server: 'offline' as const, offline: true }),
        }),
      ),
    }
  }
  async function open(key: string, slug: string) {
    const owner = await host
      .withAgent(key, async (agent) => ({ key, registration: agent.registration }))
      .catch(() => undefined)
    if (!owner) return
    const live = await agentApp(host, key, slug, owner.registration).catch(() => undefined)
    if (live) {
      recover(owner, live.app)
      await remember(owner, live.app)
      return { app: live.app, port: live.port, owner, offline: false }
    }
    if (live === null) return null
    const app = (await remembered(owner)).find((item) => item.slug === slug)
    if (app) return { app, owner, offline: true }
  }
  return { open, list }
}
