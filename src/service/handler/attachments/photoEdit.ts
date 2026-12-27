/**
 * Saving a cropped or rotated photo in the photo's place.
 *
 * The edited picture keeps the photo's name, so `attachments:`, the caption, the people and every
 * Markdown link go on pointing at it. Nothing is destroyed: the picture it replaces and the new
 * one are both versions in the photo's history (`#lib/photos/history.ts`), and any version can be
 * put back from the viewer.
 */

import { createHash, randomUUID } from 'node:crypto'
import { rename, rm, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { sha256File } from '#lib/notebook/attachments.ts'
import { renderPhotoEdit } from '#lib/photos/edit.ts'
import type { FaceImageSwap } from '#lib/photos/faces/store.ts'
import { addPhotoVersion, discardPhotoVersion, editLabel, recordCurrentVersion } from '#lib/photos/history.ts'
import type { PhotoEdit } from '#universal/photos/edit.ts'
import { sweep } from './keep.ts'

export interface SavedPhotoEdit {
  /** The version the photo was before this edit; putting it back undoes the edit */
  previous: string
  /** The edited picture's size in pixels */
  width: number
  height: number
  /** Content digest of the picture that was replaced */
  previousDigest: string
  /** Content digest of the edited picture now in its place */
  digest: string
}

/**
 * Put the edited picture in the photo's place. Both pictures are in the photo's history before
 * the photo changes, and the new bytes are written beside the photo and then take its name, so a
 * failure part-way leaves the photo as it was.
 */
export async function replacePhoto(filePath: string, edit: PhotoEdit, historyDir: string): Promise<SavedPhotoEdit> {
  const rendered = await renderPhotoEdit(filePath, edit)
  const previousDigest = await sha256File(filePath)
  const { mode } = await stat(filePath)
  const previous = await recordCurrentVersion(historyDir, filePath)
  const made = await addPhotoVersion(historyDir, filePath, rendered.data, editLabel(edit))
  const staged = path.join(path.dirname(filePath), `.sky-edit-${randomUUID()}${path.extname(filePath)}`)
  try {
    await writeFile(staged, rendered.data, { mode: mode & 0o777 })
    await rename(staged, filePath)
  } catch (err) {
    // The picture never became the photo, so it is not one of the photo's versions.
    await discardPhotoVersion(historyDir, made).catch(() => {})
    throw err
  } finally {
    await rm(staged, { force: true }).catch(() => {})
  }
  return {
    previous,
    width: rendered.width,
    height: rendered.height,
    previousDigest,
    digest: createHash('sha256').update(rendered.data).digest('hex'),
  }
}

/** What one edit moved in the face store, and the edit it belongs to. */
interface FaceMove {
  /** The version the photo was before that edit */
  previous: string
  /** Digest of the picture the edit made */
  digest: string
  faces: FaceImageSwap
}

/**
 * The face records each photo's latest edit moved. An edit knows exactly where every confirmed
 * face went, so undoing that same edit can put them back exactly. Any other restore has no such
 * map and leaves the face records alone: the viewer checks the restored picture afresh.
 */
export interface FaceMoves {
  remember(filePath: string, move: FaceMove): void
  /**
   * The move to reverse when `restoring` is put back over a photo whose picture is `digest`.
   * Whatever is restored, the photo's remembered move is forgotten: it no longer describes it.
   */
  take(filePath: string, restoring: string, digest: string): FaceImageSwap | null
}

const FACE_MOVE_TTL_MS = 10 * 60 * 1000

export function createFaceMoves(): FaceMoves {
  const moves = new Map<string, FaceMove & { expires: number }>()
  return {
    remember(filePath, move) {
      sweep(moves)
      moves.set(filePath, { ...move, expires: Date.now() + FACE_MOVE_TTL_MS })
    },
    take(filePath, restoring, digest) {
      sweep(moves)
      const move = moves.get(filePath)
      moves.delete(filePath)
      return move && move.previous === restoring && move.digest === digest ? move.faces : null
    },
  }
}
