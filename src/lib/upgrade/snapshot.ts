import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, open, rename, rm, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { missing, readJson, renameIfFree, shouldSyncWrites, writeJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import type { Range } from './discovery.ts'
import { gitText } from './git.ts'
import { guestBinary, switchBun, type BunChange } from './guestBun.ts'
import { fingerprint, hashFile, location, NotebookChanged, notebookPaths, scan, type Edit } from './notebook.ts'
import type { Rehearsal } from './plan.ts'
import { checkpoint, digest, type Installation } from './state.ts'
import { dependencies, inspectBuild, stageDependencies, type Dependency } from './switch.ts'

export interface Snapshot {
  id: string
  range: Range
  previous: string | null
  edits: Edit[]
  destinations: string[]
  /** A null fingerprint means only the app was switched. A reviewed migration can also have zero edits. */
  after: string | null
  deps: Dependency[]
  runtime?: BunChange
  /** Present only for a notebook mounted separately from the guest's checkout. */
  holdingInode?: number
}

export function snapshotDir(install: Installation, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid upgrade snapshot identifier.')
  return path.join(install.state, 'snapshots', id)
}

export const latestFile = (install: Installation) => path.join(install.state, 'latest.json')
export const latest = async (install: Installation) =>
  (await readJson<{ id: string | null }>(latestFile(install)))?.id ?? null

/** The journal and verified copies stay on the machine. Rename and exclusive
 * publication must happen on the notebook's own volume. Reserve a new private
 * folder, test hard links before moving anything, and pin its identity for recovery. */
async function holdingDirectory(install: Installation, id: string, inode?: number) {
  const dir = path.join(install.notebook, '.sky-upgrade-' + id)
  if (inode === undefined) await mkdir(dir, { mode: 0o700 })
  const info = await lstat(dir)
  if (
    !info.isDirectory() ||
    info.mode & 0o077 ||
    (inode !== undefined && info.ino !== inode) ||
    info.dev !== (await lstat(install.notebook)).dev
  )
    throw new Error('The notebook recovery folder changed. Restore the original private folder before continuing.')
  if (inode === undefined) {
    const test = path.join(dir, 'check.tmp')
    const linked = path.join(dir, 'link.tmp')
    await (await open(test, 'wx', 0o600)).close()
    try {
      await link(test, linked)
      await unlink(linked)
    } finally {
      await unlink(test)
    }
  }
  return { dir, inode: info.ino }
}

async function saveCopy(source: string, dest: string, hash: string) {
  await copyFile(source, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  if (shouldSyncWrites()) {
    const handle = await open(dest, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  if ((await hashFile(dest)) !== hash)
    throw new Error('The recovery copy does not match its source. Run sky upgrade:plan again.')
}

export async function snapshot(
  install: Installation,
  verified: Rehearsal,
  beforePublish?: () => Promise<void>,
  signal?: AbortSignal,
) {
  const { candidate, range } = verified
  const plan = verified.migration?.plan
  const edits = plan?.edits ?? []
  const { code, notebook } = install
  const id = randomUUID()
  // A cancelled reservation contains only disposable copies. Let rehearsal cleanup
  // remove it until the final preconditions pass and we publish it as a recovery point.
  const dir = path.join(verified.scratch, 'snapshot')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const device = (await lstat(dir)).dev
  const mounted = edits.length > 0 && device !== (await lstat(notebook)).dev
  if (device !== (await lstat(code)).dev || (mounted && !install.headless)) {
    throw new Error('Atomic recovery requires the checkout, upgrade state and affected notebook on the same volume.')
  }
  if (
    (await checkpoint(install)) !== range.lastMigratedHead ||
    (plan && fingerprint(await scan(notebook, undefined, signal)) !== plan.before)
  ) {
    throw new NotebookChanged()
  }
  await inspectBuild(code, range.buildHead, range.target)
  await gitText(code, 'cat-file', '-e', range.buildHead + '^{commit}')
  if (candidate.runtime) {
    const active = guestBinary(install.home)
    if (!candidate.managed || (await lstat(active)).dev !== (await lstat(dir)).dev)
      throw new Error('The managed Bun executable and recovery directory must share a volume.')
    await saveCopy(active, path.join(dir, 'bun-previous'), candidate.runtime.before)
    await rename(candidate.bun, path.join(dir, 'bun-next'))
    await switchBun(install.home, dir, candidate.runtime, true, true)
  }
  const vacated = new Set(edits.filter((edit) => edit.from !== null && edit.from !== edit.to).map((edit) => edit.from!))
  for (const [i, edit] of edits.entries()) {
    signal?.throwIfAborted()
    if (edit.from !== null && edit.before !== null) {
      const source = await location(notebook, edit.from)
      await saveCopy(source, path.join(dir, `before-${i}`), edit.before)
    }
    if (edit.to !== null && edit.after !== null) {
      if (
        edit.from !== edit.to &&
        !vacated.has(edit.to) &&
        (await hashFile(await location(notebook, edit.to))) !== null
      )
        throw new Error(`${edit.to} already exists.`)
      await saveCopy(await location(candidate.notebook, edit.to), path.join(dir, `after-${i}`), edit.after)
    }
  }
  const deps = await stageDependencies(code, candidate.code, dir, range)
  const destSet = new Set<string>(
    plan?.assessment.changes.filter((rule) => rule.kind === 'move').map((rule) => rule.to) ?? [],
  )
  for (const edit of edits) {
    if (edit.from !== null && edit.to !== null && edit.from !== edit.to) {
      const fromDir = path.posix.dirname(edit.from)
      const toDir = path.posix.dirname(edit.to)
      if (toDir !== '.' && toDir !== fromDir) destSet.add(toDir)
    }
  }
  const destinations = [...destSet]
  const data: Snapshot = {
    id,
    range,
    previous: await latest(install),
    edits,
    destinations,
    after: plan?.after ?? null,
    deps,
    runtime: candidate.runtime,
  }
  const destination = snapshotDir(install, id)
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
  await beforePublish?.()
  if (mounted) data.holdingInode = (await holdingDirectory(install, id)).inode
  await writeJson(path.join(dir, 'snapshot.json'), { data, hash: digest(JSON.stringify(data)) })
  await rename(dir, destination)
  return readSnapshot(install, id)
}

export async function readSnapshot(install: Installation, id: string) {
  const dir = snapshotDir(install, id)
  const saved = await readJson<{ data: Snapshot; hash: string }>(path.join(dir, 'snapshot.json'))
  if (!saved || saved.data.id !== id || saved.hash !== digest(JSON.stringify(saved.data)))
    throw new Error('The recovery record is missing or damaged.')
  for (const [i, edit] of saved.data.edits.entries()) {
    if (
      (edit.before !== null && (await hashFile(path.join(dir, `before-${i}`))) !== edit.before) ||
      (edit.after !== null && (await hashFile(path.join(dir, `after-${i}`))) !== edit.after)
    ) {
      throw new Error(`The recovery copy for ${edit.from ?? edit.to} is missing or damaged.`)
    }
  }
  return saved.data
}

async function fileState(install: Installation, record: Snapshot, i: number) {
  const snapshot = snapshotDir(install, record.id)
  const dir =
    record.holdingInode === undefined ? snapshot : (await holdingDirectory(install, record.id, record.holdingInode)).dir
  const edit = record.edits[i]
  const source = edit.from !== null ? await location(install.notebook, edit.from) : null
  const dest = edit.to !== null ? await location(install.notebook, edit.to) : null
  const original = path.join(dir, `held-${i}`)
  const retired = path.join(dir, `retired-${i}`)
  const src = source !== null ? await hashFile(source) : null
  const dst = dest !== null ? (dest === source ? src : await hashFile(dest)) : null
  const before =
    edit.from === null
      ? dst === null
      : edit.to === null
        ? src === edit.before
        : src === edit.before && (dest === source || dst === null)
  const after =
    edit.to === null
      ? src === null
      : edit.from === null
        ? dst === edit.after
        : dst === edit.after && (dest === source || src === null)
  // An absent file counts as an interrupted move only if we can prove we took possession of it.
  const midway = edit.from !== null && edit.to !== null && !src && !dst && (await hashFile(original)) === edit.before
  return { edit, source, dest, original, retired, before, after, midway }
}

export async function preflightRestore(
  install: Installation,
  record: Snapshot,
  interrupted: boolean,
  expectedCheckpoint?: string | null,
) {
  const { range } = record
  const { head } = await inspectBuild(install.code, range.target, range.buildHead)
  const verified = await checkpoint(install)
  const expected =
    expectedCheckpoint !== undefined
      ? expectedCheckpoint
      : record.after === null
        ? range.lastMigratedHead
        : range.target
  if (
    (!interrupted && (head !== range.target || (await gitText(install.code, 'status', '--porcelain')))) ||
    (verified !== expected && !(interrupted && verified === range.lastMigratedHead))
  ) {
    throw new Error('The checkout or notebook checkpoint changed. Review the current installation before restoring.')
  }
  await dependencies(install.code, snapshotDir(install, record.id), record.deps, false, true)
  if (record.runtime) await switchBun(install.home, snapshotDir(install, record.id), record.runtime, false, true)
  const conflicts: string[] = []
  if (record.destinations.length) {
    // New records must not be stranded in a collection the old reader cannot see.
    const migrated = new Set(record.edits.map((edit) => edit.to).filter((name): name is string => name !== null))
    for (const name of await notebookPaths(install.notebook)) {
      if (!migrated.has(name) && record.destinations.some((dest) => name.startsWith(dest + '/'))) conflicts.push(name)
    }
  }
  for (const i of record.edits.keys()) {
    const { before, after, midway, edit } = await fileState(install, record, i)
    if (!after && !(interrupted && (before || midway))) conflicts.push(edit.to ?? edit.from ?? '')
  }
  if (conflicts.length)
    throw new Error(`Preserve subsequent edits first. Rollback conflicts with ${conflicts.join(', ')}.`)
}

/** Files leave the live tree only by moving intact into the private recovery directory. */
export async function changeFile(install: Installation, record: Snapshot, i: number, forward: boolean) {
  const dir = snapshotDir(install, record.id)
  const { edit, source, dest, original, retired, before, after, midway } = await fileState(install, record, i)
  if (forward ? after : before) return
  const label = edit.from ?? edit.to ?? 'file'
  if (!midway && (forward ? !before : !after)) throw new Error(`${label} changed. Preserve the edit before continuing.`)
  const held = forward ? original : retired
  // In a folder shared with a VM, SmolVM makes a file read-only when one of its two names is deleted. So there it only
  // ever has one. Sky is paused during a migration, so the rename needs no lock.
  // See lib/agents/docs/2026-12-22-shared-folder-hard-links.md.
  const publish = record.holdingInode === undefined ? link : renameIfFree
  const outgoing = forward ? source : dest
  const outgoingHash = forward ? edit.before : edit.after
  const incoming = forward ? dest : source
  const incomingHash = forward ? edit.after : edit.before
  if (incoming !== null && incomingHash !== null) {
    const temp = path.join(path.dirname(held), randomUUID() + '.tmp')
    // Prepare and verify on the destination volume before taking possession of
    // the original. A full or read-only mount leaves the live file in place.
    await saveCopy(path.join(dir, `${forward ? 'after' : 'before'}-${i}`), temp, incomingHash)
    try {
      await chmod(temp, edit.mode)
      await mkdir(path.dirname(incoming), { recursive: true })
      if ((await lstat(path.dirname(incoming))).dev !== (await lstat(temp)).dev)
        throw new Error(
          `Cannot publish ${edit.to ?? edit.from} across a nested mount. Restore the notebook layout first.`,
        )
      if (!midway && outgoing !== null && outgoingHash !== null) {
        if ((await hashFile(held)) !== null) throw new Error('An unexpected recovery file is present.')
        await rename(outgoing, held)
        if ((await hashFile(held)) !== outgoingHash) {
          // An editor won the last race. Return its bytes without replacing a new destination.
          await publish(held, outgoing)
          throw new Error(`${label} was edited during migration. Its contents were preserved.`)
        }
      }
      // Exclusive publication. A sync tool creating the destination wins and we stop.
      await publish(temp, incoming)
    } finally {
      await rm(temp, { force: true })
    }
  } else if (outgoing !== null && outgoingHash !== null) {
    if ((await hashFile(held)) !== null) throw new Error('An unexpected recovery file is present.')
    await rename(outgoing, held)
    if ((await hashFile(held)) !== outgoingHash) {
      await publish(held, outgoing)
      throw new Error(`${label} was edited during migration. Its contents were preserved.`)
    }
  }
}

export async function retireManifest(install: Installation, record: Snapshot) {
  const file = path.join(skyLocalDir(install.home), 'sky.commands.json')
  await rename(file, path.join(snapshotDir(install, record.id), `commands-${randomUUID()}.json`)).catch(
    (error: unknown) => {
      if (!missing(error)) throw error
    },
  )
}
