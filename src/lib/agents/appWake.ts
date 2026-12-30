import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWrite, hash, missing } from '#lib/jobs/files.ts'
import { AppSlug } from '#lib/views/schema.ts'
import { appLocal, readRegistration } from './appRegistry.ts'
import { agentWorkspaceKey } from './work/assignmentWorkspace.ts'
import type { AssignmentStore } from './work/store.ts'

type Scope = { workId?: string; workspace?: string }
type Signal = Scope & { file: string; token: string }
export type AppWake = Signal & { slug: string; improvement?: never }
export type UpgradeWake = Signal & {
  slug: string | null
  improvement: { target: string; app: string | null; opportunity: string; evidence: string }
}
export type AgentWake = AppWake | UpgradeWake

// Upgrade findings share the existing worker and its durable acknowledgement. They are never app input.
export async function pendingAgentWakes(store: AssignmentStore): Promise<AgentWake[]> {
  const signals: AgentWake[] = await pendingAppWakes(appLocal(store))
  if (store.upgradeWakes) signals.push(...(await store.upgradeWakes().catch(() => [])))
  return signals
}

export function wakeContext(wakes: AgentWake[]) {
  const appWakes = wakes.flatMap((wake) => (wake.improvement ? [] : [wake.slug]))
  const upgradeReview = wakes.flatMap((wake) => (wake.improvement ? [wake.improvement] : []))
  return {
    ...(appWakes.length && { appWakes }),
    ...(upgradeReview.length && { upgradeReview }),
  }
}

// Signals belong to the app's data directory. An optional navigation link may change independently.
export function appWorkspaceKey({ workId, workspace }: Scope) {
  return workspace ?? (workId ? undefined : agentWorkspaceKey)
}

// Keep the same signal across code updates, but never transfer a request to a different owner.
export function appWakeFile(local: string, slug: string, spec: Scope) {
  const scope = hash(JSON.stringify([undefined, appWorkspaceKey(spec)]))
  return join(local, 'app-servers', AppSlug.parse(slug) + '.' + scope + '.wake')
}

// The server supplies only an opaque change token. Its actual requests stay in its own files.
async function readToken(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size !== 36 || info.nlink !== 1) return
    const bytes = Buffer.alloc(37)
    if ((await handle.read(bytes)).bytesRead !== 36) return
    return z.uuid().safeParse(bytes.toString('utf8', 0, 36)).data
  } finally {
    await handle.close()
  }
}

export async function pendingAppWakes(local?: string): Promise<AppWake[]> {
  if (!local) return []
  const root = join(local, 'app-servers')
  const files = await readdir(root).catch((error: unknown) => {
    if (missing(error)) return []
    throw error
  })
  const pending: AppWake[] = []
  for (const name of files.sort()) {
    if (!name.endsWith('.wake')) continue
    const file = join(root, name)
    const token = await readToken(file).catch(() => undefined)
    if (!token || token === (await readToken(file + '.ack').catch(() => undefined))) continue
    const slug = name.split('.')[0]
    const registration = await readRegistration(local, slug).catch(() => undefined)
    if (!registration) continue
    const { workId } = registration.spec
    const workspace = appWorkspaceKey(registration.spec)
    if (!workspace) continue
    if (file !== appWakeFile(local, slug, registration.spec)) {
      // An older running server can still have an unacknowledged token under its original filename.
      if (!workId || file !== join(root, slug + '.' + hash(JSON.stringify([workId, workspace])) + '.wake')) continue
    }
    pending.push({ slug, file, token, workId, workspace })
  }
  return pending
}

// A later write can arrive during the turn. Acknowledge the observed token separately, never unlink the signal.
export async function acknowledgeAppWakes(wakes: AgentWake[]) {
  for (const { file, token } of wakes) await atomicWrite(file + '.ack', token)
}
