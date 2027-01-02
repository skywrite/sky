import { existsSync, watchFile, unwatchFile, type Stats } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { guestRequests } from '#lib/involvement/guest.ts'
import { reviewBrief } from '#lib/involvement/protocol.ts'
import { skyProposal } from '#lib/involvement/sky.ts'
import { boot, isProcessAlive, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { paused } from '#lib/upgrade/gate.ts'
import { gitText, isCommit } from '#lib/upgrade/git.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import { guestBuildsDir } from '#shared/config/roots.ts'
import { managedGuest } from '../managedGuest.ts'

// The updater owns the main checkout. A detached worktree keeps even untracked changes available
// for inspection after an upgrade, without carrying untested code into the next build.
const builds = (i: Installation) => guestBuildsDir(i.home)
const selection = (i: Installation) => join(i.state, 'local-sky.json')
const lock = (i: Installation) => join(i.state, 'local-sky-lock')
const entry = 'src/commands/all/service/start.ts'
type Selection = { base: string; booting?: boolean; pid?: number; boot?: string }
const selected = (i: Installation) => readJson<Selection>(selection(i))

async function workspace(i: Installation, base: string, create = false) {
  if (!isCommit(base)) throw new Error('Cannot identify the installed Sky build.')
  const dir = join(builds(i), base)
  if (create && !existsSync(dir)) {
    await mkdir(builds(i), { recursive: true, mode: 0o700 })
    await gitText(i.code, 'worktree', 'add', '--detach', dir, base)
  }
  if (
    !existsSync(join(dir, entry)) ||
    (await realpath(dir)) !== dir ||
    (await gitText(dir, 'rev-parse', '--show-toplevel')) !== dir ||
    (await gitText(dir, 'rev-parse', 'HEAD')) !== base
  )
    throw new Error('Check the local Sky worktree for this build. Prepare it with sky agent:maintenance --sky prepare.')
  return dir
}

export const proposalInput = reviewBrief.extend({ files: z.array(z.string().min(1).max(300)).min(1).max(64) })

export async function proposeSky(i: Installation, local: string, input: unknown) {
  if (!managedGuest() || !i.headless) throw new Error('Only a managed agent can propose a local Sky change.')
  const parsed = proposalInput.safeParse(input)
  if (!parsed.success)
    throw new Error('Provide a title, problem, change, checks, risks and a list of relative file paths.')
  const { files, ...brief } = parsed.data
  return withProcessLock(lock(i), async () => {
    if (paused(i.root)) throw new Error('Wait for Sky to finish updating and check the current build.')
    const base = await gitText(i.code, 'rev-parse', 'HEAD')
    const item = await skyProposal(await workspace(i, base), base, brief, files)
    if (paused(i.root) || (await gitText(i.code, 'rev-parse', 'HEAD')) !== base)
      throw new Error('The installed build changed. Test against the current build before proposing the fix.')
    return guestRequests(local).submit(item)
  })
}

export async function localSky(i: Installation, action: string) {
  if (!managedGuest() || !i.headless) throw new Error('Local Sky changes require a managed agent VM.')
  return withProcessLock(lock(i), async () => {
    if (paused(i.root)) throw new Error('Sky is updating. Wait for the update to finish and check the installed build.')
    if (action === 'deactivate') {
      await writeJson(selection(i), null)
      return 'Selected the official service for the next idle reload. Local changes were preserved.'
    }
    const base = await gitText(i.code, 'rev-parse', 'HEAD')
    if (action === 'status') {
      const saved = await selected(i)
      if (!saved) return 'The official Sky service is selected.'
      if (saved.base !== base) return 'The local fix belongs to an earlier build. The official service is selected.'
      if (saved.booting) return 'Local startup is unconfirmed. The next launch will use the official service.'
      const running = saved.pid && isProcessAlive(saved.pid, saved.boot)
      return (running ? 'Running local service from ' : 'The next idle reload will use ') + join(builds(i), base)
    }
    if (action === 'prepare') return workspace(i, base, true)
    if (action !== 'activate') throw new Error('Choose --sky prepare, activate, deactivate or status.')
    const dir = await workspace(i, base)
    if (!existsSync(join(dir, 'src/node_modules')))
      throw new Error('Install the frozen dependencies in the local Sky worktree and test the fix before activation.')
    await writeJson(selection(i), { base })
    return 'Selected ' + dir + ' for the next idle service reload. Verify the original operation after reload.'
  })
}

/** A broken import or a crash during boot must leave a way back to the official service.
 * Upgrade and recovery boots always test the official code. */
export async function localService(i: Installation) {
  if (!i.headless || !managedGuest() || paused(i.root) || !existsSync(selection(i))) return
  return withProcessLock(lock(i), async () => {
    const saved = await selected(i)
    if (!saved || saved.booting || saved.base !== (await gitText(i.code, 'rev-parse', 'HEAD'))) return
    await writeJson(selection(i), { base: saved.base, booting: true })
    return join(await workspace(i, saved.base), entry)
  })
}

/** Only a confirmed local process on this build and boot is a rollback candidate. */
export async function runningLocalService(i: Installation) {
  if (!i.headless || !managedGuest()) return
  const saved = await selected(i)
  if (
    saved?.pid &&
    saved.boot === boot &&
    isProcessAlive(saved.pid, saved.boot) &&
    saved.base === (await gitText(i.code, 'rev-parse', 'HEAD'))
  )
    return saved.pid
}

/** A copy that passed startup can still stall later. Preserve its files and any newer selection. */
export async function retireLocalService(i: Installation, pid: number) {
  if (!i.headless || !managedGuest() || !existsSync(selection(i))) return
  return withProcessLock(lock(i), async () => {
    const saved = await selected(i)
    if (saved?.pid !== pid || saved.boot !== boot) return
    await writeJson(selection(i), null)
    return true
  }).catch(() =>
    console.warn('Could not deselect the failed local Sky service. Check sky agent:maintenance --sky status.'),
  )
}

export async function watchLocalSky(i: Installation, src: string, reload: () => void) {
  if (!i.headless || !managedGuest()) return
  const file = selection(i)
  return withProcessLock(lock(i), async () => {
    const saved = await selected(i)
    if (src !== join(i.code, 'src')) {
      // A deactivation during startup must not be undone by a late confirmation.
      if (!saved || !isCommit(saved.base) || src !== join(builds(i), saved.base, 'src')) {
        reload()
        return
      }
      await writeJson(file, { base: saved.base, pid: process.pid, boot })
    }
    // Watch the selection, not the worktree being prepared. The normal reload gate waits for idle.
    const changed = (current: Stats, previous: Stats) => {
      if (current.ino === previous.ino && current.mtimeMs === previous.mtimeMs) return
      unwatchFile(file, changed)
      reload()
    }
    watchFile(file, { persistent: false, interval: 3000 }, changed)
    return () => unwatchFile(file, changed)
  })
}
