import { mkdir, readdir, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { DIR_SKY_LOCAL } from '#config'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'

// Transcripts hold command output. Keep them on the VM's own disk, never in the folders shared with the host.
const saved = join(DIR_SKY_LOCAL, 'terminal')
const abandoned = 30 * 24 * 60 * 60_000

/** The folder where Pi saves one unfinished job. Opening the same job again finds what the last run left.
 * A canceled or revised assignment never comes back for its job, so clear old ones here. */
export async function openJob(job: string, root = saved): Promise<string> {
  const folder = join(root, job)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const now = epochMillisecondsNow()
  await utimes(folder, now / 1000, now / 1000)
  for (const name of await readdir(root)) {
    const info = await stat(join(root, name)).catch(() => undefined)
    if (info && now - info.mtimeMs > abandoned) await closeJob(name, root)
  }
  return folder
}

/** Only once the job's result is recorded elsewhere, or a crash in between would lose the work. */
export async function closeJob(job: string, root = saved): Promise<void> {
  await rm(join(root, job), { recursive: true, force: true })
}
