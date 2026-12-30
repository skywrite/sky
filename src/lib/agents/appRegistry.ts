import { readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { hash, missing, readOptional } from '#lib/jobs/files.ts'
import { AppSlug, type AppsStore, type SkyAppSummary } from '#lib/views/apps.ts'
import { Id } from '#lib/workstreams/types.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'

export const appTarget = z.strictObject({ slug: AppSlug, revision: z.string().regex(/^[a-f0-9]{64}$/) })
export const appManifest = z.strictObject({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).optional(),
  version: z.string().trim().min(1).max(120).optional(),
  command: z.array(z.string().min(1).max(4096)).min(1).max(64),
  workId: Id.optional(),
  workspace: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})

export function appLocal(store: { agentConfigFile?: string }) {
  return store.agentConfigFile ? dirname(store.agentConfigFile) : undefined
}

export async function readRegistration(local: string, slug: string) {
  const file = join(local, 'app-servers', AppSlug.parse(slug) + '.json')
  const raw = await readOptional(file)
  if (raw === undefined) return
  const spec = appManifest.parse(JSON.parse(raw))
  const stamp = Instant.fromEpochMilliseconds(Math.trunc((await stat(file)).mtimeMs)).toString()
  // A worker can read the registration without opening a port or spawning a second copy of the server.
  // Its editing revision survives process restarts. Frame tickets still use a fresh revision on every boot.
  return { spec, updatedAt: stamp, revision: hash(JSON.stringify(spec)) }
}

type Listing = Pick<SkyAppSummary, 'slug' | 'title' | 'summary' | 'revision' | 'updatedAt' | 'workId'> & {
  runtime: 'server' | 'snapshot'
}

function snapshot({ slug, title, summary, revision, updatedAt, workId }: SkyAppSummary): Listing {
  return { slug, title, summary, revision, updatedAt, workId, runtime: 'snapshot' }
}

/** Only the agent can inspect older content as a migration input. Work links to servers exclusively. */
export function agentAppIndex(apps: AppsStore, key: string, local?: string) {
  async function registered(slug: string): Promise<Listing | undefined> {
    const entry = local && (await readRegistration(local, slug))
    if (!entry) return
    const { spec, revision, updatedAt } = entry
    return {
      slug,
      title: spec.title,
      summary: spec.summary,
      workId: spec.workId,
      revision,
      updatedAt,
      runtime: 'server',
    }
  }
  async function get(slug: string) {
    const server = await registered(slug)
    if (server) return server
    const record = await apps.migration.get(slug)
    if (record?.source === 'agent' && record.ownerKey === key) return snapshot({ ...record, workId: record.work?.id })
  }
  async function servers() {
    const results: Listing[] = []
    if (local) {
      const names = await readdir(join(local, 'app-servers')).catch((error: unknown) => {
        if (missing(error)) return []
        throw error
      })
      for (const name of names) {
        if (!name.endsWith('.json')) continue
        const item = await registered(name.slice(0, -5)).catch(() => undefined)
        if (item) results.push(item)
      }
    }
    return results
  }
  async function list() {
    const results = new Map<string, Listing>()
    for (const item of await apps.migration.list(key)) {
      if (item.source === 'agent') results.set(item.slug, snapshot(item))
    }
    for (const server of await servers()) results.set(server.slug, server)
    return [...results.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  return { get, list, servers }
}
