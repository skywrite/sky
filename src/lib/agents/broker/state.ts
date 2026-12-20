import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, withProcessLockAt, writeJson } from '#lib/jobs/files.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { AgentError } from '../host.ts'
import type { Binding } from '../software/connection.ts'
import { preferences, type Account, type Activity, type Grant, type Preferences, type Review } from './protocol.ts'

export const now = epochMillisecondsNow
export const directory = (local: string) => join(local, 'broker')
export const localOf = (b: Binding) => b.roots.DIR_SKY_LOCAL
export const changed = 'The agent or its access changed. Refresh the profile and try again.'
export const defaults: Preferences = {
  paused: false,
  requestsPerHour: 240,
  network: 'observe',
  destinations: [],
  monitor: true,
  browserSites: [],
  publish: 'off',
  signup: 'off',
  publishAt: [],
  signupAt: [],
  auditor: false,
}
export type Policy = {
  registration: string
  settings: Preferences
  version: number
  grants: Grant[]
  pending: Review[]
  requests: number[]
  limitedUntil?: number
}

export async function policy(local: string, registration: string, required = false): Promise<Policy> {
  const data = await readJson<Policy>(join(directory(local), 'policy.json'))
  if (!data && required) throw new AgentError('Missing network policy. Stop the VM and check its profile.')
  if (!data) return { registration, settings: { ...defaults }, version: 0, grants: [], pending: [], requests: [] }
  if (data.registration !== registration) throw new AgentError(changed)
  data.settings = preferences.parse(data.settings)
  return data
}

// Policy writers hold the same per-registration lock as deletion and replacement.
export const savePolicy = (local: string, state: Policy) => writeJson(join(directory(local), 'policy.json'), state)
export const lockRegistry = <T>(owner: string, fn: () => Promise<T>) =>
  withProcessLockAt(join(directory(owner), 'registry.lock'), fn)
export async function registry(owner: string) {
  return (await readJson<Account[]>(join(directory(owner), 'accounts.json'))) ?? []
}
export const saveRegistry = (owner: string, accounts: Account[]) =>
  writeJson(join(directory(owner), 'accounts.json'), accounts)
export function visible(accounts: Account[], b: Binding) {
  return accounts.filter((a) => a.home === 'owner' || a.home === b.registration)
}

// Append a single bounded record under a short cross-process lock. Never truncate
// evidence when the reader pages through recent activity or Sky restarts.
export async function logEvent(
  local: string,
  source: Activity['source'],
  status: Activity['status'],
  detail: string,
  ref?: string,
) {
  const root = directory(local)
  return withProcessLockAt(join(root, 'activity.lock'), async () => {
    const at = now()
    const item: Activity = {
      id: randomUUID(),
      at,
      source,
      status,
      detail: detail.replace(/[\p{C}]/gu, ' ').slice(0, 540),
      ref,
    }
    const dir = join(root, 'activity')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = await open(join(dir, Math.floor(at / 86_400_000) + '.jsonl'), 'a', 0o600)
    try {
      await file.writeFile(JSON.stringify(item) + '\n')
      if (source !== 'linux' && source !== 'network') await file.sync()
    } finally {
      await file.close()
    }
    if (source === 'audit' && (status === 'warning' || status === 'failed')) {
      const index = join(root, 'findings.json')
      const earlier = (await readJson<Activity[]>(index)) ?? []
      await writeJson(index, [item, ...earlier.slice(0, 19)])
    }
    return item
  })
}

// Walk backwards in blocks, keeping memory bounded even during a burst of traffic.
export async function recent(local: string, limit = 80, before?: string) {
  const dir = join(directory(local), 'activity')
  const files = (
    await readdir(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
  )
    .filter((f) => /^\d+\.jsonl$/.test(f))
    .sort((a, b) => parseInt(b) - parseInt(a))
  const result: Activity[] = []
  let collecting = !before
  for (const name of files) {
    const file = await open(join(dir, name), 'r')
    try {
      let end = (await file.stat()).size
      let tail: Buffer = Buffer.alloc(0)
      while (end > 0) {
        const n = Math.min(32768, end)
        const block = Buffer.alloc(n)
        end -= n
        await file.read(block, 0, n, end)
        const bytes = Buffer.concat([block, tail])
        const start = end ? bytes.indexOf(10) + 1 : 0
        tail = bytes.subarray(0, start)
        for (const line of bytes.subarray(start).toString().split('\n').reverse()) {
          if (!line) continue
          let event: Activity
          try {
            event = JSON.parse(line)
          } catch {
            continue
          }
          if (collecting) result.push(event)
          if (event.id === before) collecting = true
          if (result.length === limit) return result
        }
      }
    } finally {
      await file.close()
    }
  }
  return result
}
