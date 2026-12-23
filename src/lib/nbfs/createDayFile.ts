import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { HEADLESS } from '#config'
import { missing } from '#lib/jobs/files.ts'
import { atomicWrite, withLock } from '#lib/outbox/files.ts'

/**
 * Publish a complete canonical day file without overwriting or creating a day-2.md.
 *
 * On the Mac: write day.md.tmp, add the name day.md, then delete the .tmp name. In an agent, a SmolVM bug makes day.md
 * read-only at that delete, so there Sky renames day.md.tmp to day.md instead.
 * See lib/agents/docs/2026-12-22-shared-folder-hard-links.md.
 */
export async function createDayFile(file: string, content: string, sharedFolder = HEADLESS): Promise<boolean> {
  await mkdir(path.dirname(file), { recursive: true })
  if (sharedFolder) {
    return withLock(`${file}.create.lock`, async () => {
      if (await occupied(file)) return false
      await atomicWrite(file, content)
      return true
    })
  }
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await atomicWrite(temporary, content)
    try {
      await link(temporary, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
    return true
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

/** Anything holding the name counts, including a broken symlink, as it does for `link`. */
async function occupied(file: string): Promise<boolean> {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}
