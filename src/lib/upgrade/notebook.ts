import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { missing } from '#lib/jobs/files.ts'
import { isAgentPath } from '#shared/config/roots.ts'
import { digest } from './state.ts'

export interface NotebookFile {
  name: string
  hash: string
  mode: number
}

export interface Edit {
  from: string | null
  to: string | null
  before: string | null
  after: string | null
  mode: number
}

/** Only raised before the first live operation. Manual approval always belongs to one plan. */
export class NotebookChanged extends Error {
  constructor() {
    super('The notebook changed during review. Run sky upgrade:plan again.')
  }
}

export function relativeName(name: string) {
  if (!name || /[\x00-\x1f\\:]/.test(name) || name.split('/').some((part) => !part || part.startsWith('.'))) {
    throw new Error('Only visible relative notebook paths can be migrated.')
  }
  if (isAgentPath(name)) throw new Error('Upgrade each agent notebook from its own Sky installation.')
  return name
}

/** Check each parent, including dangling symlinks. Never follow a notebook link into another tree. */
export async function location(root: string, name: string) {
  let current = root
  const parts = relativeName(name).split('/')
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part)
    const entry = await lstat(current).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (!entry) break
    if (i < parts.length - 1 ? !entry.isDirectory() : !entry.isFile()) {
      throw new Error(`Unexpected file, directory or link at ${name}. Review the path before upgrading.`)
    }
  }
  return path.join(root, name)
}

export async function hashFile(file: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      if ((await handle.stat()).size <= 1024 * 1024) hash.update(await handle.readFile())
      else for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
    } finally {
      await handle.close()
    }
    return hash.digest('hex')
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

export const fingerprint = (files: NotebookFile[]) => digest(JSON.stringify(files))

/** Rehearse only this notebook. A guest can be running a different build and migration history. */
export async function notebookPaths(root: string, copyTo?: string, signal?: AbortSignal) {
  const names: string[] = []
  async function visit(relative: string) {
    signal?.throwIfAborted()
    if (copyTo) await mkdir(path.join(copyTo, relative), { recursive: true, mode: 0o700 })
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || (!relative && isAgentPath(entry.name))) continue
      const name = relativeName(path.join(relative, entry.name))
      if (entry.isDirectory()) await visit(name)
      else if (entry.isFile()) names.push(name)
      else throw new Error(`Review the link or special file at ${name} before upgrading.`)
    }
  }
  await visit('')
  return names.sort()
}

export async function scan(root: string, copyTo?: string, signal?: AbortSignal): Promise<NotebookFile[]> {
  const names = await notebookPaths(root, copyTo, signal)
  const files: NotebookFile[] = []
  // Order is part of a plan's fingerprint. Finish every in-flight copy before the caller
  // can tear down the worktree, including when another file disappears or a check cancels.
  for (let offset = 0; offset < names.length; offset += 8) {
    signal?.throwIfAborted()
    const batch = await Promise.allSettled(
      names.slice(offset, offset + 8).map(async (name) => {
        const file = path.join(root, name)
        const info = await lstat(file)
        if (!info.isFile()) throw new Error(`${name} changed during inspection. Try again.`)
        const saved = copyTo ? path.join(copyTo, name) : file
        if (copyTo) await copyFile(file, saved, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        const hash = await hashFile(saved)
        const after = await lstat(file)
        if (!hash || info.ino !== after.ino || info.dev !== after.dev || info.ctimeMs !== after.ctimeMs)
          throw new Error(`${name} changed during inspection. Try again.`)
        return { name, hash, mode: info.mode & 0o777 }
      }),
    )
    for (const item of batch) {
      if (item.status === 'rejected') throw item.reason
      files.push(item.value)
    }
  }
  return files
}

export async function markdown(file: string) {
  const bytes = await readFile(file)
  const text = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(text)))
    throw new Error(`${path.basename(file)} is not UTF-8. Review it before upgrading.`)
  return text
}

const folded = (name: string) => name.normalize('NFC').toLowerCase()

/** Compute the exact set of file changes (deletes, moves, edits, creates) between two scanned notebook trees. */
export function diffNotebook(before: NotebookFile[], after: NotebookFile[]): Edit[] {
  const beforeMap = new Map(before.map((file) => [file.name, file]))
  const afterMap = new Map<string, NotebookFile>()
  const afterFolded = new Set<string>()
  for (const file of after) {
    relativeName(file.name)
    const key = folded(file.name)
    if (afterFolded.has(key)) throw new Error(`Case-only path collision at ${file.name}. Review the migration.`)
    afterFolded.add(key)
    afterMap.set(file.name, file)
  }
  const edits: Edit[] = []
  for (const old of before) {
    const next = afterMap.get(old.name)
    if (next && (old.hash !== next.hash || old.mode !== next.mode)) {
      edits.push({ from: old.name, to: next.name, before: old.hash, after: next.hash, mode: next.mode })
    }
  }
  const removed = before.filter((file) => !afterMap.has(file.name))
  const added = after.filter((file) => !beforeMap.has(file.name))
  const removedFolded = new Set(removed.map((file) => folded(file.name)))
  for (const file of added) {
    if (removedFolded.has(folded(file.name))) {
      throw new Error(`Case-only rename to ${file.name} is not supported across filesystems. Review it manually.`)
    }
  }
  const matchedRemoved = new Set<string>()
  const matchedAdded = new Set<string>()
  const moves: Edit[] = []
  // Pass 1: exact content hash matches (preferring identical basenames).
  for (const old of removed) {
    const candidates = added.filter((next) => !matchedAdded.has(next.name) && next.hash === old.hash)
    if (!candidates.length) continue
    const base = path.posix.basename(old.name)
    const match = candidates.find((next) => path.posix.basename(next.name) === base) ?? candidates[0]
    matchedRemoved.add(old.name)
    matchedAdded.add(match.name)
    moves.push({ from: old.name, to: match.name, before: old.hash, after: match.hash, mode: match.mode })
  }
  // Pass 2: unambiguous same-basename matches (file moved and modified together).
  const remainingRemoved = removed.filter((file) => !matchedRemoved.has(file.name))
  const remainingAdded = added.filter((file) => !matchedAdded.has(file.name))
  const countByBase = (list: NotebookFile[]) => {
    const counts = new Map<string, number>()
    for (const file of list) {
      const base = path.posix.basename(file.name)
      counts.set(base, 1 + (counts.get(base) ?? 0))
    }
    return counts
  }
  const removedCounts = countByBase(remainingRemoved)
  const addedCounts = countByBase(remainingAdded)
  for (const old of remainingRemoved) {
    const base = path.posix.basename(old.name)
    if (removedCounts.get(base) !== 1 || addedCounts.get(base) !== 1) continue
    const match = remainingAdded.find((next) => path.posix.basename(next.name) === base)!
    matchedRemoved.add(old.name)
    matchedAdded.add(match.name)
    moves.push({ from: old.name, to: match.name, before: old.hash, after: match.hash, mode: match.mode })
  }
  const deletes: Edit[] = removed
    .filter((file) => !matchedRemoved.has(file.name))
    .map((old) => ({ from: old.name, to: null, before: old.hash, after: null, mode: old.mode }))
  const creates: Edit[] = added
    .filter((file) => !matchedAdded.has(file.name))
    .map((next) => ({ from: null, to: next.name, before: null, after: next.hash, mode: next.mode }))
  const byPath = (a: Edit, b: Edit) => {
    const ka = a.from ?? a.to ?? ''
    const kb = b.from ?? b.to ?? ''
    return ka < kb ? -1 : ka > kb ? 1 : 0
  }
  return [...deletes.sort(byPath), ...moves.sort(byPath), ...edits.sort(byPath), ...creates.sort(byPath)]
}
