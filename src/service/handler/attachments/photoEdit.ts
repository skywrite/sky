/**
 * Saving a cropped or rotated photo in the photo's place, and taking that back.
 *
 * The edited picture keeps the photo's name, so `attachments:`, the caption, the people and every
 * Markdown link go on pointing at it. Nothing is destroyed: the version it replaces moves to the
 * Trash, and an undo swaps the two back while this process still remembers the edit.
 *
 * LATER: keep every version of a photo (not built).
 * The Trash is a stopgap. It can be emptied, and nothing in Sky lists what an edit replaced. The
 * intent is that each edit keeps the version before it, so any earlier one, the untouched
 * original above all, can be looked at and put back at any time.
 *   - Where it plugs in: `replacePhoto` is the one place a version is displaced. Its `trashFile`
 *     call becomes a move into a history that travels with the photo, for example a hidden
 *     `.sky-history/<file>/` folder beside it, and never the Trash.
 *   - What each entry holds: the replaced bytes untouched, when, and what produced the next
 *     version: the `PhotoEdit` for a crop or rotate, the prompt and selected area for an AI edit
 *     (see `PhotoEditor.tsx`), or "restored" when an older version was put back. Holding the edit
 *     also lets a later crop start again from the original instead of re-compressing the last
 *     result.
 *   - What reads it: a History list in the viewer's Details, newest first, with what changed,
 *     when, a small preview and "Put this version back". Undo then means "put the previous
 *     version back", and `EditUndoBook` with its ten-minute memory goes away.
 *   - What has to follow the photo: a rename moves its history, deleting the photo sends its
 *     history to the Trash with it, and a Moment's source cleanup counts history as part of the
 *     photo. Confirmed faces already follow one edit (`LocalFaceStore.replaceAttachmentImage`);
 *     putting an older version back needs the same call with that version's digest.
 *   - To decide first: whether old versions are kept forever, since each is a full-size file.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rename, rm, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { sha256File } from '#lib/notebook/attachments.ts'
import { renderPhotoEdit } from '#lib/photos/edit.ts'
import type { FaceImageSwap } from '#lib/photos/faces/store.ts'
import type { PhotoEdit } from '#universal/photos/edit.ts'
import { moveFile, sweep, trashFile } from './keep.ts'

export interface ReplacedPhoto {
  /** Where the replaced version landed in the Trash */
  trashedPath: string
  /** The edited picture's size in pixels */
  width: number
  height: number
  /** Content digest of the version that was replaced */
  previousDigest: string
  /** Content digest of the edited picture now in its place */
  digest: string
}

/**
 * Put the edited picture in the photo's place. The new bytes are written beside the photo first,
 * and the version they replace is in the Trash before they take its name: nothing is overwritten,
 * and a failure part-way leaves the photo as it was.
 */
export async function replacePhoto(filePath: string, edit: PhotoEdit, trashDir: string): Promise<ReplacedPhoto> {
  const rendered = await renderPhotoEdit(filePath, edit)
  const previousDigest = await sha256File(filePath)
  const { mode } = await stat(filePath)
  const staged = path.join(path.dirname(filePath), `.sky-edit-${randomUUID()}${path.extname(filePath)}`)
  try {
    await writeFile(staged, rendered.data, { mode: mode & 0o777 })
    const trashedPath = await trashFile(filePath, trashDir)
    try {
      await rename(staged, filePath)
    } catch (err) {
      await moveFile(trashedPath, filePath).catch(() => {})
      throw err
    }
    return {
      trashedPath,
      width: rendered.width,
      height: rendered.height,
      previousDigest,
      digest: createHash('sha256').update(rendered.data).digest('hex'),
    }
  } finally {
    await rm(staged, { force: true }).catch(() => {})
  }
}

/** One saved edit, as much as undoing it needs. */
export interface RememberedEdit {
  filePath: string
  trashedPath: string
  /** Digest of the edited picture: undo only swaps back while the photo is still this picture */
  digest: string
  /** What the edit moved in the face store, when it moved anything */
  faces: FaceImageSwap | null
}

/** Recent edits by token, so the viewer's Undo can name the one it means. */
export interface EditUndoBook {
  remember(edit: RememberedEdit): string
  find(token: string): RememberedEdit | null
  forget(token: string): void
}

const UNDO_TTL_MS = 10 * 60 * 1000

export function createEditUndoBook(): EditUndoBook {
  const edits = new Map<string, RememberedEdit & { expires: number }>()
  return {
    remember(edit) {
      sweep(edits)
      const token = randomUUID()
      edits.set(token, { ...edit, expires: Date.now() + UNDO_TTL_MS })
      return token
    },
    find(token) {
      sweep(edits)
      return edits.get(token) ?? null
    },
    forget(token) {
      edits.delete(token)
    },
  }
}

export type UndoneEdit = { ok: true } | { ok: false; message: string }

/**
 * Swap the earlier version back out of the Trash. The edited picture goes to the Trash in its
 * turn, so an undo destroys nothing either. Refused, with the photo untouched, when the earlier
 * version has left the Trash or the photo has changed again since the edit.
 */
export async function undoPhotoEdit(edit: RememberedEdit, trashDir: string): Promise<UndoneEdit> {
  if (!existsSync(edit.trashedPath)) {
    return { ok: false, message: 'The earlier version is no longer in the Trash, so this edit can’t be undone.' }
  }
  const current = existsSync(edit.filePath) ? await sha256File(edit.filePath) : null
  if (current !== edit.digest) {
    return {
      ok: false,
      message: 'This photo has changed since that edit. The earlier version is still in the Trash.',
    }
  }
  const editedInTrash = await trashFile(edit.filePath, trashDir)
  try {
    await moveFile(edit.trashedPath, edit.filePath)
  } catch (err) {
    await moveFile(editedInTrash, edit.filePath).catch(() => {})
    throw err
  }
  return { ok: true }
}
