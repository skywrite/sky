import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'
import process from 'node:process'
import { missing } from '#lib/jobs/files.ts'
import { AgentError } from '../host.ts'
import { validName, type Entry, type LinkedFolder, type Selection } from './protocol.ts'

export type Root = { location: string; identity: string }
export type Grant = LinkedFolder & Root & { members?: string[] }
type Item = Entry & { identity: string }
const unavailable = 'The linked folder changed or is unavailable. Restore it or link it again in Resources.'
const stamp = (...fields: bigint[]) => createHash('sha256').update(fields.join(':')).digest('hex').slice(0, 32)
const identity = (s: BigIntStats) => stamp(s.dev, s.ino, s.birthtimeNs)
const version = (s: BigIntStats) => stamp(s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.ctimeNs, s.size)
const regular = (s: BigIntStats) => s.isFile() && s.nlink === 1n
// Darwin O_NOFOLLOW_ANY covers *every* path component. Never substitute O_NOFOLLOW alone.
const noLinks = 0x20000000
const stat = (path: string) => lstat(path, { bigint: true })
const maxEntries = 10000
const tooMany = 'Choose a smaller folder with at most 10,000 entries.'

async function directory(path: string, expected?: string) {
  if (process.platform !== 'darwin') throw new AgentError('Linked folders require the owner’s Mac.')
  const handle = await open(path, constants.O_DIRECTORY | noLinks)
  if (expected && identity(await handle.stat({ bigint: true })) !== expected) {
    await handle.close()
    throw new AgentError(unavailable)
  }
  return handle
}

export async function rootOf(location: string): Promise<Root> {
  const root = await realpath(location)
  const handle = await directory(root)
  try {
    return { location: root, identity: identity(await handle.stat({ bigint: true })) }
  } finally {
    await handle.close()
  }
}

export async function verifyRoot(root: Root) {
  try {
    await (await directory(root.location, root.identity)).close()
  } catch {
    throw new AgentError(unavailable)
  }
}

function item(path: string, info: BigIntStats): Item {
  return {
    path,
    kind: info.isDirectory() ? 'folder' : 'file',
    bytes: Number(info.size),
    identity: identity(info),
    version: version(info),
  }
}

// Inventory is metadata only. An initial membership follows an original across a rename,
// but an unrelated replacement at the same path does not inherit that membership.
export async function inventory(root: Root, subfolders: boolean, members?: string[]) {
  const rows: Item[] = []
  const scope = members && new Set(members)
  let seen = 0
  async function walk(relative: string, id: string) {
    const path = join(root.location, relative)
    const pinned = await directory(path, id)
    try {
      const names = await readdir(path, { withFileTypes: true })
      seen += names.length
      if (seen > maxEntries) throw new AgentError(tooMany)
      for (const entry of names) {
        if (!validName(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue
        const name = relative ? relative + '/' + entry.name : entry.name
        if (name.length > 1024 || (!subfolders && entry.isDirectory())) continue
        const info = await stat(join(path, entry.name)).catch((error) => {
          if (missing(error)) return undefined
          throw error
        })
        if (!info || (!info.isDirectory() && !regular(info))) continue
        const current = item(name, info)
        if (scope && !scope.has(current.identity)) continue
        rows.push(current)
        if (info.isDirectory()) await walk(name, current.identity)
      }
      await verifyRoot({ location: path, identity: id })
    } finally {
      await pinned.close()
    }
  }
  await walk('', root.identity)
  return rows
}

export function summarize(rows: Item[]): Selection['preview'] {
  function summary(entries: Item[]) {
    const types = new Map<string, number>()
    let bytes = 0
    for (const entry of entries) {
      bytes += entry.bytes
      const ext = extname(entry.path).slice(1).toLowerCase()
      const type = /^[a-z0-9]{1,16}$/.test(ext) ? ext : 'other'
      types.set(type, (types.get(type) ?? 0) + 1)
    }
    return {
      files: entries.length,
      bytes,
      types: Array.from(types)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([type]) => type),
    }
  }
  const files = rows.filter((row) => row.kind === 'file')
  return { top: summary(files.filter((row) => !row.path.includes('/'))), all: summary(files) }
}
