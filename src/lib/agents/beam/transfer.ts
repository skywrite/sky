import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { readJson, renameIfFree, writeJson } from '#lib/jobs/files.ts'
import { checkFolder, pendingBeamFile, stateDir, type Roots } from '../runtime.ts'
import { verifyDisksClosed } from '../shutdown.ts'
import { present, snapshotId } from './snapshot.ts'

const journal = z.object({
  id: z.uuid(),
  registration: z.string().min(1),
  source: z.number().int().positive(),
  running: z.boolean(),
})
const receipt = journal.extend({ snapshot: snapshotId, home: snapshotId, lock: snapshotId.optional() })
type Journal = z.infer<typeof journal>
type Receipt = z.infer<typeof receipt>
export type Direction = 'local' | 'back' | 'recover'
export type Handoff = {
  stop: () => Promise<void>
  resume: (running: boolean) => Promise<void>
  transfer: (paths: {
    work: string
    original: string
    previous?: string
  }) => Promise<Pick<Receipt, 'snapshot' | 'home' | 'lock'>>
}

// SmolVM records absolute paths. Only ever open a VM in its registered directory.
// A clone is disposable until verified. Never boot or modify a parked disk directly.
export async function cloneDisk(disk: string, work: string, state: string) {
  await checkFolder(disk)
  await verifyDisksClosed(disk)
  const temp = join(work, 'copy')
  await promisify(execFile)('/bin/cp', ['-cR', disk, temp], { timeout: 300_000 })
  await renameIfFree(temp, state)
}

export async function handoff(roots: Roots, registration: string, direction: Direction) {
  const dir = join(roots.DIR_SKY_LOCAL, 'beam')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await checkFolder(dir)
  const pending = pendingBeamFile(roots)
  const latest = join(dir, 'latest.json')
  const state = stateDir(roots)
  const disk = (id: string) => join(dir, id, 'vm')
  const recovery = 'Run sky agent:beam ' + basename(roots.DIR_SKY_LOCAL) + ' --recover.'
  function validate(data: Journal) {
    if (data.registration !== registration)
      throw new Error('The Beam record belongs to a different agent. Check the registration before recovery.')
  }
  async function verifyOriginal(path: string, data: Journal) {
    await checkFolder(path)
    if ((await lstat(path)).ino !== data.source)
      throw new Error('The original VM folder changed. Restore the saved disk before continuing.')
  }
  async function rollback(data: Journal, runtime: Pick<Handoff, 'stop' | 'resume'>) {
    validate(data)
    const run = join(dir, data.id)
    await checkFolder(run)
    const original = disk(data.id)
    if (await present(original)) {
      await verifyOriginal(original, data)
      if (await present(state)) {
        await runtime.stop()
        await renameIfFree(state, join(run, 'failed'))
      }
      await renameIfFree(original, state)
    }
    // Also covers interruptions before the first rename and after putting the disk back.
    await verifyOriginal(state, data)
    await runtime.resume(data.running)
    await renameIfFree(pending, join(run, 'recovered.json'))
    await rm(join(run, 'staging'), { recursive: true, force: true }).catch(() => {})
  }
  if (direction === 'recover') {
    if (!(await present(pending))) throw new Error('There is no interrupted Beam to recover.')
    const data = journal.parse(await readJson(pending))
    return {
      recover: async (runtime: Pick<Handoff, 'stop' | 'resume'>) => {
        await rollback(data, runtime)
        return data
      },
    }
  }
  if (await present(pending)) throw new Error('A previous Beam was interrupted. ' + recovery)
  let previous: string | undefined
  if (direction === 'back') {
    if (!(await present(latest))) throw new Error('There is no previous local VM. Start with --to local.')
    const last = receipt.parse(await readJson(latest))
    validate(last)
    await checkFolder(join(dir, last.id))
    previous = disk(last.id)
    await verifyOriginal(previous, last)
  }
  return {
    dir,
    run: async (running: boolean, runtime: Handoff) => {
      // A random internal transaction ID also names the immutable parked copy.
      const data = { id: randomUUID(), registration, running, source: (await lstat(state)).ino }
      const run = join(dir, data.id)
      const original = disk(data.id)
      const work = join(run, 'staging')
      await mkdir(run, { mode: 0o700 })
      await mkdir(work, { mode: 0o700 })
      await writeJson(pending, data)
      try {
        await runtime.stop()
        await renameIfFree(state, original)
        const result = await runtime.transfer({ work, original, previous })
        const saved = receipt.parse({ ...data, ...result })
        await writeJson(join(run, 'snapshot.json'), saved)
        await writeJson(pending, saved)
        await runtime.resume(running)
        // Commit with a single rename. Until this point recovery always selects the original.
        await rename(pending, latest)
        await rm(work, { recursive: true, force: true }).catch(() => {})
        return saved
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        try {
          await rollback(data, runtime)
        } catch (problem) {
          throw new Error(
            reason +
              ' Sky could not confirm recovery. ' +
              recovery +
              ' ' +
              (problem instanceof Error ? problem.message : String(problem)),
            { cause: problem },
          )
        }
        throw new Error(reason + ' Sky restored the original VM.', { cause: error })
      }
    },
  }
}
