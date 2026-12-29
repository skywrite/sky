import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWrite, hash, missing } from '#lib/outbox/files.ts'
import { AppSlug } from '#lib/views/schema.ts'
import { readRegistration } from './appRegistry.ts'
import { agentWorkspaceKey } from './work/assignmentWorkspace.ts'

type Scope = { workId?: string; workspace?: string }
export type AppWake = Scope & { slug: string; file: string; token: string }

// A standalone registration can omit its workspace. Tracked work must identify its own.
export function appWorkspaceKey({ workId, workspace }: Scope) {
  return workspace ?? (workId ? undefined : agentWorkspaceKey)
}

// Keep the same signal across code updates, but never transfer a request to a different owner.
export function appWakeFile(local: string, slug: string, spec: Scope) {
  const scope = hash(JSON.stringify([spec.workId, appWorkspaceKey(spec)]))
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
    if (!workspace || (!workId && workspace !== agentWorkspaceKey)) continue
    if (file !== appWakeFile(local, slug, registration.spec)) continue
    pending.push({ slug, file, token, workId, workspace })
  }
  return pending
}

// A later write can arrive during the turn. Acknowledge the observed token separately, never unlink the signal.
export async function acknowledgeAppWakes(wakes: AppWake[]) {
  for (const { file, token } of wakes) await atomicWrite(file + '.ack', token)
}
