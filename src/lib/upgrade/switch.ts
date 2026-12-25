import { lstat, mkdir, readdir, rename, rmdir, statfs } from 'node:fs/promises'
import * as path from 'node:path'
import { missing } from '#lib/jobs/files.ts'
import type { Range } from './discovery.ts'
import { checkoutHazard, git, gitText, isCommit } from './git.ts'

async function entry(file: string) {
  return lstat(file).catch((error: unknown) => {
    if (missing(error)) return null
    throw error
  })
}

/** Two-tree checkout refuses modified files. Check ignored destinations too, including
 * symlinks and ignored parents. An upgrade has no authority to overwrite a local secret. */
async function checkAdditions(code: string, from: string, to: string) {
  const names = await gitText(code, 'diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', from, to, '--')
  for (const name of names.split('\0').filter(Boolean)) {
    const parts = name.split('/')
    let file = code
    for (const [i, part] of parts.entries()) {
      file = path.join(file, part)
      const exists = await entry(file)
      if (!exists) break
      if (i === parts.length - 1 || !exists.isDirectory())
        throw new Error(`A local path conflicts with ${name}. Resolve it before upgrading.`)
    }
  }
}

export async function inspectBuild(code: string, from: string, to: string) {
  const hazard = await checkoutHazard(code)
  if (hazard) throw new Error(hazard)
  if (![from, to].every(isCommit) || (await gitText(code, 'symbolic-ref', 'HEAD')) !== 'refs/heads/main')
    throw new Error('Expected the main checkout.')
  const head = await gitText(code, 'rev-parse', 'HEAD')
  if (head !== from && head !== to) throw new Error('HEAD changed. Preserve the new commits before retrying recovery.')
  // A packed checkout inherits the builder's cached file metadata. Refresh it
  // without staging anything, then check the working tree and index separately.
  await gitText(code, 'update-index', '-q', '--refresh')
  if (!(await git(code, ['diff-files', '--quiet', '--ignore-submodules=none', '--'])).success) {
    throw new Error('The checkout contains edited files. Preserve local work before retrying.')
  }
  const matches = async (ref: string) => (await git(code, ['diff-index', '--cached', '--quiet', ref, '--'])).success
  const tree = (await matches(to)) ? to : (await matches(from)) ? from : null
  if (!tree) throw new Error('The Git index contains local edits. Preserve them before retrying recovery.')
  if (tree !== to) await checkAdditions(code, tree, to)
  return { head, tree }
}

/** The index and ref are separate crash boundaries. Both are compared with the journal
 * on every attempt. A half-switched index can therefore be reversed without a hard reset. */
export async function switchBuild(code: string, from: string, to: string) {
  const { head, tree } = await inspectBuild(code, from, to)
  if (tree !== to) await gitText(code, 'read-tree', '-m', '-u', tree, to)
  if (head !== to) await gitText(code, 'update-ref', '-m', 'Sky upgrade', 'refs/heads/main', to, head)
  if ((await gitText(code, 'rev-parse', 'HEAD')) !== to || (await gitText(code, 'status', '--porcelain'))) {
    throw new Error('The checkout changed during the switch. Review local changes before resuming.')
  }
}

export interface Dependency {
  name: string
  original: string | null
  staged: string
  /** On OverlayFS either the image directory or the reserved backup may end up holding the original files. */
  overlaySource?: string
}

async function identity(dir: string) {
  const info = await entry(dir)
  if (!info) return null
  if (!info.isDirectory()) throw new Error(`Expected a dependency directory at ${dir}.`)
  return `${info.dev}:${info.ino}`
}

const overlayfs = 0x794c7630

export async function stageDependencies(code: string, candidate: string, snapshot: string, range: Range) {
  const deps: Dependency[] = []
  const trees = ['node_modules', 'src/node_modules']
  // Avoid archiving an identical dependency tree on every source-only push. Rehearsal
  // always uses fresh frozen installs, and the installed app must still pass its own checks.
  if (
    (range.buildHead === range.target || range.lastMigratedHead === range.buildHead) &&
    (await Promise.all(trees.map((name) => identity(path.join(code, name))))).every(Boolean) &&
    (
      await git(code, [
        'diff',
        '--quiet',
        range.buildHead,
        range.target,
        '--',
        '.bun-version',
        '**/package.json',
        '**/bun.lock',
        '**/bunfig.toml',
        '**/patches/**',
        'package.json',
        'bun.lock',
        'bunfig.toml',
      ])
    ).success
  )
    return deps
  for (const [i, name] of trees.entries()) {
    const live = path.join(code, name)
    const original = await identity(live)
    const source = path.join(candidate, name)
    const staged = await identity(source)
    if (!staged) throw new Error(`The candidate did not install ${name}.`)
    await rename(source, path.join(snapshot, `staged-${i}`))
    const dep: Dependency = { name, original, staged }
    if (original && process.platform === 'linux' && (await statfs(live)).type === overlayfs) {
      const saved = path.join(snapshot, `original-${i}`)
      const info = await lstat(live)
      if (info.dev !== (await lstat(snapshot)).dev)
        throw new Error(`Keep ${name} on the same filesystem as the upgrade snapshot.`)
      await mkdir(saved, { mode: info.mode & 0o777 })
      // Keep the backup's identity in original so older installers can also
      // roll back the first upgrade from a packed image.
      dep.overlaySource = original
      dep.original = await identity(saved)
      if (!dep.original) throw new Error(`Could not reserve the recovery directory for ${name}.`)
    }
    deps.push(dep)
  }
  return deps
}

// OverlayFS can refuse a whole-directory rename even on one mount. Move
// entries intact, keeping both root identities until the last entry has moved.
// Recovery can then merge the two halves in reverse after any interruption.
async function moveContents(source: string, destination: string) {
  for (const item of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, item.name)
    const to = path.join(destination, item.name)
    const existing = await entry(to)
    if (!item.isDirectory()) {
      if (existing) throw new Error(`Preserve the conflicting dependency at ${to} before recovery.`)
      await rename(from, to)
      continue
    }
    const info = await lstat(from)
    if (!info.isDirectory() || (existing && !existing.isDirectory()) || info.dev !== (await lstat(destination)).dev)
      throw new Error(`Unexpected dependency directory at ${from}.`)
    if (!existing) await mkdir(to, { mode: info.mode & 0o777 })
    await moveContents(from, to)
  }
  await rmdir(source)
}

export async function dependencies(
  code: string,
  dir: string,
  deps: Dependency[],
  forward: boolean,
  verifyOnly = false,
  archive = rename,
) {
  for (const [i, { name, original, staged, overlaySource }] of deps.entries()) {
    const live = path.join(code, name)
    const saved = path.join(dir, `original-${i}`)
    const ready = path.join(dir, `staged-${i}`)
    const [current, past, future] = await Promise.all([identity(live), identity(saved), identity(ready)])
    const split = !!overlaySource && current === overlaySource && past === original && future === staged
    const before = (current === original || current === overlaySource) && !past && future === staged
    const backedUp = past === original || past === overlaySource
    const between = !current && backedUp && future === staged
    const after = current === staged && backedUp && !future
    if (!split && !before && !between && !after)
      throw new Error(`${name} was replaced outside Sky. Preserve those dependencies before recovery.`)
    if (verifyOnly) continue
    if (!forward && split) {
      await moveContents(saved, live)
    } else if (forward && !after) {
      if (split) {
        try {
          await archive(live, saved)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
          await moveContents(live, saved)
        }
      } else if (before && original) await archive(live, saved)
      await rename(ready, live)
    } else if (!forward && !before) {
      if (after) await rename(live, ready)
      if (original) await rename(saved, live)
    }
  }
}
