import { link } from 'node:fs/promises'
import { HEADLESS } from '#config'
import { renameIfFree } from '#lib/jobs/files.ts'
import { withLock } from '#lib/outbox/files.ts'

/**
 * Give a finished file a new name without ever replacing another file. A taken name throws `EEXIST`.
 *
 * On the Mac this adds a hard link, so the old name stays until the caller deletes it. In an agent, a SmolVM bug makes
 * a file read-only when one of its two names is deleted, so there the file is renamed and the old name is already gone.
 * See lib/agents/docs/2026-12-22-shared-folder-hard-links.md.
 */
export async function linkOrRename(from: string, to: string, inAgent = HEADLESS): Promise<'linked' | 'renamed'> {
  if (!inAgent) {
    await link(from, to)
    return 'linked'
  }
  await withLock(`${to}.create.lock`, () => renameIfFree(from, to))
  return 'renamed'
}
