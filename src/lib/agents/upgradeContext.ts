import { constants } from 'node:fs'
import { open, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type * as Config from '#config'
import type { MigrationWorkspace } from '#lib/upgrade/review.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { workstreamFile } from '#lib/workstreams/files.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { agentAppIndex, readRegistration } from './appRegistry.ts'
import { agentKey } from './types.ts'
import { agentWorkspace, assignmentWorkspace } from './work/assignmentWorkspace.ts'
import { draftActivity, isAssignment } from './work/identity.ts'

const message = z.object({
  turn: z.object({ at: z.string(), text: z.string(), reply: z.string() }),
  pending: z.unknown().optional(),
  broker: z.boolean().optional(),
  appReceipt: z.boolean().optional(),
  appFeedback: z.boolean().optional(),
})

// Copy selected evidence into scratch, never mount the live workspace in a migration.
async function readEvidence(root: string, path: string, limit: number) {
  const file = await workstreamFile(root, path)
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}

async function recentConversation(stateDir: string) {
  const raw = await readEvidence(stateDir, join(stateDir, 'agent-chat.json'), 16 * 1024 * 1024)
  if (!raw) return
  // Include answered messages. A conversation may have ended without delivering the requested change.
  return z
    .array(z.unknown())
    .parse(JSON.parse(raw))
    .flatMap((input) => {
      const entry = message.safeParse(input).data
      if (!entry || entry.pending || entry.broker || entry.appReceipt || entry.appFeedback) return []
      const { at, text, reply } = entry.turn
      return [{ at, owner: text.slice(0, 1200), reply: reply.slice(-1200) }]
    })
    .slice(-32)
}

// Include only code from a builder release. Never follow a user-supplied server command or copy its data directory.
async function stageSources(local: string, slug: string, revision: string, scratch: string) {
  const server = await readRegistration(local, slug)
  const version = server?.spec.version
  if (!server || server.revision !== revision || !version || !/^[a-f0-9]{64}$/.test(version)) return
  const release = await workstreamFile(local, join(local, 'app-servers', slug, 'releases', version))
  const files: string[] = []
  for (const name of await readdir(release)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:ts|js|mjs|css|html)$/.test(name)) continue
    const source = await readEvidence(local, join(release, name), 256 * 1024).catch(() => undefined)
    if (!source) continue
    const file = 'app-' + slug + '-' + name
    await writeFile(join(scratch, file), source, { mode: 0o600, flag: 'wx' })
    files.push(file)
  }
  return files
}

export async function stageAgentContext(
  install: Installation,
  scratch: string,
  config: Pick<typeof Config, 'DIR_HOME' | 'DIR_SKY_LOCAL' | 'DIR_STATE' | 'DIR_BASE' | 'DIR_CODE'>,
): Promise<MigrationWorkspace['agentContext']> {
  if (
    !install.headless ||
    install.home !== config.DIR_HOME ||
    install.notebook !== config.DIR_BASE ||
    install.code !== config.DIR_CODE
  )
    return
  const local = config.DIR_SKY_LOCAL
  const agent = agentIdentity(readSkyConfigFile(join(local, 'config.jsonc'))?.parsed.agent)
  if (!agent) return
  const key = agent.folder ?? agentKey(agent.name)
  const { dir, stateDir, contentRoot } = workstreamStoragePaths(config)
  // Deliberately omit the live store's initializer. Planning must not migrate or write the guest's records.
  const store = new WorkstreamStore(dir, stateDir, config.DIR_BASE, undefined, contentRoot)
  const index = agentAppIndex(createAppsStore(join(stateDir, 'apps')), key, local)
  const apps = await index.list()
  const current = await store.list().catch(() => [])
  const work: object[] = []
  for (const item of current) {
    if (!isAssignment(item) || item.state !== 'active') continue
    const draft = item.activities.find((activity) => activity.id === draftActivity)
    work.push({
      title: item.title,
      brief: item.intent.slice(0, 1200),
      apps: apps.filter((app) => app.workId === item.id).map((app) => app.slug),
      feedback: draft?.notes.slice(-2000),
      waitingFor: draft?.waitingFor.slice(0, 500),
      progress: item.assignment.progress?.notes.slice(-1200),
      workspace: await assignmentWorkspace(local, item.id, item.assignment.requestHash).recall(),
    })
    if (work.length === 32) break
  }
  const catalog: object[] = []
  for (const { slug, revision, title, summary, runtime } of apps) {
    const sources =
      runtime === 'server' ? await stageSources(local, slug, revision, scratch).catch(() => undefined) : undefined
    catalog.push({ slug, title, summary, runtime, sources })
  }
  const file = join(scratch, 'agent-context.json')
  await writeFile(
    file,
    JSON.stringify(
      {
        role: agent.role,
        apps: catalog,
        workspace: await agentWorkspace(local).recall(),
        recentChat: await recentConversation(stateDir).catch(() => undefined),
        work,
      },
      null,
      2,
    ),
    { mode: 0o600, flag: 'wx' },
  )
  return { file, key, apps }
}
