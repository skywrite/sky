/**
 * Where a file dropped or pasted into a document goes (CLP-16). A day
 * document's files join that day's attachments (`attachments/YYYY/MM/DD/`
 * under `userDataDir`, i.e. `DIR_DAY_ATTACHMENTS`) and are recorded in its
 * `attachments:` frontmatter; any other document's files sit under
 * `files/<document-dir>` (`DIR_FILES`) — `files/library/guides/` for
 * `library/guides/x.md`. On read, legacy top-level `<userDataDir>/<dir>`
 * files still resolve as a fallback.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { attachmentDestination } from '#lib/notebook/attachmentPaths.ts'
import { copyFileDedup, safeAttachmentName } from '#lib/notebook/attachments.ts'

export {
  attachmentCandidates,
  attachmentDestination,
  type AttachmentDestination,
} from '#lib/notebook/attachmentPaths.ts'

export interface StoreAttachmentInput {
  userDataDir: string
  /** The document's notebook-relative path */
  relativePath: string
  /** The name the file arrived with */
  name: string
  data: Uint8Array
}

export interface StoredAttachment {
  /** The name the copy carries — the original, or `_2`-suffixed when a different file holds it */
  file: string
  /** The day whose attachments hold it — set for day documents only */
  day?: string
}

export { safeAttachmentName }

/**
 * Copies the bytes into the document's attachment directory, deduplicated by
 * content: the same file arriving twice keeps one copy and one name; a
 * different file wanting the same name gets `_2`.
 */
export async function storeAttachment(
  input: StoreAttachmentInput,
  destination = attachmentDestination(input.relativePath, input.userDataDir),
): Promise<StoredAttachment> {
  const stagingDir = path.join(input.userDataDir, 'tmp')
  await mkdir(destination.dir, { recursive: true })
  await mkdir(stagingDir, { recursive: true })
  const staging = path.join(stagingDir, `attach-${randomUUID()}`)
  try {
    await writeFile(staging, input.data)
    const file = await copyFileDedup(staging, destination.dir, safeAttachmentName(input.name))
    if (!file) throw new Error('The file could not be staged')
    const listed = destination.prefix ? `${destination.prefix}/${file}` : file
    return destination.day ? { file: listed, day: destination.day } : { file: listed }
  } finally {
    await rm(staging, { force: true })
  }
}
