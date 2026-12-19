import { mkdir, rmdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { AgentError } from '#lib/agents/host.ts'
import type { Roots } from '#lib/agents/runtime.ts'
import { moveFile, trashFile } from '../attachments/keep.ts'

async function reserve(trashDir: string, key: string) {
  await mkdir(trashDir, { recursive: true })
  for (let i = 1; ; i++) {
    const folder = join(trashDir, 'Sky agent - ' + key + (i === 1 ? '' : ' (' + i + ')'))
    try {
      await mkdir(folder, { mode: 0o700 })
      return folder
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/** Keep each original folder name for recovery. Move the registration last so a failed move can be retried. */
export async function trashAgent(roots: Roots, trashDir: string) {
  const key = basename(roots.DIR_SKY_LOCAL)
  const moved: { from: string; to: string }[] = []
  const containers: string[] = []
  try {
    const folder = await reserve(trashDir, key)
    containers.push(folder)
    for (const [label, from] of [
      ['Notebook', roots.DIR_BASE],
      ['Data', roots.DIR_USER_DATA],
      ['Runtime', roots.DIR_SKY_LOCAL],
    ] as const) {
      const target = join(folder, label)
      containers.push(target)
      moved.push({ from, to: await trashFile(from, target) })
    }
  } catch (error) {
    let recovered = true
    for (const { from, to } of moved.reverse()) {
      try {
        await moveFile(to, from)
      } catch {
        recovered = false
      }
    }
    for (const dir of containers.toReversed()) await rmdir(dir).catch(() => {})
    throw new AgentError(
      recovered
        ? 'Sky couldn’t move ' + key + ' to Trash. Check folder permissions and free space, then retry.'
        : 'Sky couldn’t restore every folder for ' +
            key +
            '. Check “' +
            basename(containers[0]!) +
            '” in Trash before restarting the agent.',
      { cause: error },
    )
  }
}
