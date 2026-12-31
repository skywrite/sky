import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { missing } from '#lib/jobs/files.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { checkFolder, findSmolvm, machineArgs, smolvm, vmName, type Roots } from './runtime.ts'
import { stopTemporaryMachine } from './shutdown.ts'
import { prepareFlox } from './software/flox.ts'

type Part = 'sky' | 'browser'
interface Build {
  dir: string
  part: Part
}

const uid = String(process.getuid?.() ?? 0)
const file = (dir: string, part: Part) => path.join(dir, part === 'sky' ? 'sky.smolmachine' : 'browser.tar')
export const hostLocal = (roots: Roots) => path.dirname(path.dirname(roots.DIR_SKY_LOCAL))

async function prepared(target: string) {
  try {
    const info = await lstat(target)
    if (!info.isFile() || !info.size) throw new Error('Check the cached Sky image in ' + target + ' and retry.')
    return true
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}

// A v1 pack can contain an updater that cannot move the image's dependency
// directories on OverlayFS, so it may never install the fix on its own.
// Keep the browser archive paired with the same base and Bun pin.
async function prepare(local: string, part: Part, wait: boolean) {
  const parent = path.join(local, 'agent-images')
  const pin = (await readFile(new URL('../../../.bun-version', import.meta.url), 'utf8')).trim()
  if (!/^\d+\.\d+\.\d+$/.test(pin))
    throw new Error('Check the Bun version in the Sky checkout before preparing an agent.')
  const dir = path.join(parent, `ubuntu-24.04-v3-${process.arch}-${uid}-bun-${pin}`)
  for (const folder of [parent, dir]) {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await checkFolder(folder)
  }
  const target = file(dir, part)
  if (!(await prepared(target))) {
    const job = createProcessJob<Build, void>({
      dir: path.join(dir, part + '-build'),
      module: import.meta.url,
    })
    const run = await job.start({ dir, part })
    if (wait) await job.wait(run.id)
  }
  return target
}

export const warmImage = (local: string) => prepare(local, 'sky', false)
export const skyImage = (roots: Roots) => prepare(hostLocal(roots), 'sky', true)
export const browserArchive = (roots: Roots) => prepare(hostLocal(roots), 'browser', true)

/** Only disposable, unmounted builders may publish software. Never snapshot a registered agent. */
export default async function build({ dir, part }: Build) {
  const target = file(dir, part)
  if (await prepared(target)) return // another worker finished between the cache check and start
  const binary = await findSmolvm()
  if (!binary) throw new Error('Install SmolVM on the host, then retry.')
  const work = await mkdtemp(path.join(dir, 'build-'))
  const state = path.join(work, 'vm')
  const vm = smolvm(binary, state)
  const browser = part === 'browser'
  let safeToRemove = true
  try {
    await mkdir(state, { mode: 0o700 })
    const args = machineArgs(browser ? file(dir, 'sky') : undefined)
    await vm.command([...args, '--', '/bin/sleep', 'infinity'], 120_000)
    safeToRemove = false
    try {
      await vm.command(['start', '--name', vmName], 240_000)
      if (browser) {
        await vm.install('browser-cache', 'UTC')
        await vm.command(['cp', vmName + ':/tmp/browser.tar', file(work, part)], 180_000)
      } else {
        await vm.install('base', 'UTC', undefined, uid)
        await prepareFlox(vm, 'image')
      }
    } finally {
      await stopTemporaryMachine(vm, state)
      safeToRemove = true
    }
    if (!browser) await vm.run(['pack', 'create', '--from-vm', vmName, '-o', path.join(work, 'sky')], 240_000)
    await rename(file(work, part), target)
  } finally {
    if (safeToRemove) await rm(work, { recursive: true, force: true })
  }
}
