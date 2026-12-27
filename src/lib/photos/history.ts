/**
 * Every version of a photo that Sky has edited, kept in Sky's state.
 *
 * A photo's versions sit in a folder named for the photo's own place in the data folder:
 *
 *   <data>/attachments/2026/06/14/Kite.jpg                     the photo, always a copy of one version
 *   <data>/state/photo-history/attachments/2026/06/14/Kite.jpg/
 *     2026-06-14_101500_Original.jpg
 *     2026-06-14_164502_Cropped.jpg
 *
 * The folder is the whole record. A version's name says when it was made and what made it, and
 * there is no index beside it. Each version is written once, when it is made, and never changed
 * or removed. Putting an earlier version back copies it over the photo and adds nothing, so the
 * photo is always one of its versions and no step can lose a picture.
 *
 * A photo changed by another program is picked up the next time Sky touches it: before an edit or
 * a restore replaces the picture, that picture is recorded here if it is not here already.
 */

import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { sha256File } from '#lib/notebook/attachments.ts'
import { epochMillisecondsNow, Instant, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { isWholePicture, type PhotoEdit } from '#universal/photos/edit.ts'

/** Where the two kinds of photo live: nearly all in the data folder, a few beside a note in the notebook. */
export interface PhotoHomes {
  userDataDir: string
  notebookDir: string
}

/** One version of a photo, as the viewer lists it. */
export interface PhotoVersion {
  /** The version's file name in the photo's history folder */
  id: string
  /** What made it: Original, Cropped, Rotated, Cropped and rotated, Edited elsewhere */
  label: string
  /** When it was made, `YYYY-MM-DD HH:MM` in this computer's own time */
  made: string
  /** True for the version the photo is right now */
  current: boolean
}

/** A version the viewer asked for that is not in the photo's history. */
export class PhotoVersionMissing extends Error {}

/** `YYYY-MM-DD_HHMMSS_Label.ext`: the stamp sorts versions in the order they were made. */
const VERSION_NAME = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})\d{2}_([A-Za-z]+(?:-[A-Za-z]+)*)\.[A-Za-z0-9]+$/
const STAMP_LENGTH = 'YYYY-MM-DD_HHMMSS'.length

/** The root of all photo history for one data folder. */
export function photoHistoryRoot(userDataDir: string): string {
  return path.join(userDataDir, 'state', 'photo-history')
}

/**
 * The history folder of a photo, or of a folder of photos: the history root, then the path the
 * photo has inside the data folder. A photo kept inside the notebook goes under `in-notebook/`.
 * Null for a path in neither place.
 */
export async function photoHistoryDir(target: string, homes: PhotoHomes): Promise<string | null> {
  // A photo that has just been renamed or moved to the Trash is no longer there to resolve:
  // resolve the nearest folder that is, and keep the rest of the path as written.
  const real = async (location: string): Promise<string> => {
    const resolved = path.resolve(location)
    try {
      return await realpath(resolved)
    } catch {
      const parent = path.dirname(resolved)
      return parent === resolved ? resolved : path.join(await real(parent), path.basename(resolved))
    }
  }
  const file = await real(target)
  const inside = (root: string): string | null => {
    const relative = path.relative(root, file)
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null
  }
  const root = photoHistoryRoot(homes.userDataDir)
  const inData = inside(await real(homes.userDataDir))
  // Sky's own state is never a photo's home, so history cannot nest inside itself.
  if (inData) return inData.split(path.sep)[0] === 'state' ? null : path.join(root, inData)
  const inNotebook = inside(await real(homes.notebookDir))
  return inNotebook ? path.join(root, 'in-notebook', inNotebook) : null
}

/** The label a crop-and-rotate edit gives the version it makes. */
export function editLabel(edit: PhotoEdit): string {
  const cropped = !isWholePicture(edit.crop)
  if (cropped && edit.turns !== 0) return 'Cropped-and-rotated'
  return cropped ? 'Cropped' : 'Rotated'
}

function stampAt(epochMilliseconds: number): string {
  return Instant.fromEpochMilliseconds(Math.trunc(epochMilliseconds))
    .toZonedDateTimeISO(ZonedDateTime.now().timezone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'second' })
    .replace('T', '_')
    .replaceAll(':', '')
}

/** A name for a new version that sorts after every version already there, even one made in the same second. */
function versionName(names: readonly string[], madeAt: number, label: string, extension: string): string {
  const last = names.at(-1)?.slice(0, STAMP_LENGTH) ?? ''
  let at = madeAt
  let stamp = stampAt(at)
  for (let step = 1000; stamp <= last; step *= 2) {
    at += step
    stamp = stampAt(at)
  }
  return `${stamp}_${label}${extension}`
}

/** The versions in a history folder, oldest first. Anything that is not a version is passed over. */
async function versionNames(historyDir: string): Promise<string[]> {
  try {
    return (await readdir(historyDir)).filter((name) => VERSION_NAME.test(name)).sort()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

/** The version whose bytes are exactly the photo's, if there is one. */
async function versionMatching(
  historyDir: string,
  names: readonly string[],
  photoPath: string,
): Promise<string | null> {
  const photo = await stat(photoPath).catch(() => null)
  if (!photo) return null
  let digest: string | null = null
  // Newest first: the photo is nearly always the last version made.
  for (const id of names.toReversed()) {
    const candidate = path.join(historyDir, id)
    if ((await stat(candidate).catch(() => null))?.size !== photo.size) continue
    digest ??= await sha256File(photoPath)
    if ((await sha256File(candidate)) === digest) return id
  }
  return null
}

/** Where a version's file is, or null when the name is not a version's name. */
export function photoVersionPath(historyDir: string, id: string): string | null {
  return VERSION_NAME.test(id) && path.basename(id) === id ? path.join(historyDir, id) : null
}

/** A photo's versions, newest first. Empty for a photo Sky has never edited. */
export async function listPhotoVersions(historyDir: string, photoPath: string): Promise<PhotoVersion[]> {
  const names = await versionNames(historyDir)
  if (names.length === 0) return []
  const current = await versionMatching(historyDir, names, photoPath)
  return names.toReversed().map((id) => {
    const [, day, hour, minute, label] = VERSION_NAME.exec(id)!
    return { id, label: label!.replaceAll('-', ' '), made: `${day} ${hour}:${minute}`, current: id === current }
  })
}

/**
 * Make sure the picture the photo is right now has a version, and say which one. The first
 * picture ever recorded is the Original. A picture found later that Sky did not make came from
 * another program.
 */
export async function recordCurrentVersion(historyDir: string, photoPath: string): Promise<string> {
  const names = await versionNames(historyDir)
  const existing = await versionMatching(historyDir, names, photoPath)
  if (existing) return existing
  const photo = await stat(photoPath)
  // As old as the file says, but at least a second ago, so the edit that follows sorts after it.
  const madeAt = Math.min(photo.mtimeMs, epochMillisecondsNow() - 1000)
  const label = names.length === 0 ? 'Original' : 'Edited-elsewhere'
  const id = versionName(names, madeAt, label, path.extname(photoPath))
  await mkdir(historyDir, { recursive: true })
  // A clone where the disk can make one, so keeping the picture costs no space until it changes.
  await copyFile(photoPath, path.join(historyDir, id), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  return id
}

/** Keep a picture Sky has just made as the photo's newest version. */
export async function addPhotoVersion(
  historyDir: string,
  photoPath: string,
  data: Uint8Array,
  label: string,
): Promise<string> {
  const id = versionName(await versionNames(historyDir), epochMillisecondsNow(), label, path.extname(photoPath))
  const { mode } = await stat(photoPath)
  await mkdir(historyDir, { recursive: true })
  await writeFile(path.join(historyDir, id), data, { mode: mode & 0o777, flag: 'wx' })
  return id
}

/** Take back a version that never became the photo, because the save that made it failed. */
export async function discardPhotoVersion(historyDir: string, id: string): Promise<void> {
  const file = photoVersionPath(historyDir, id)
  if (file) await rm(file, { force: true })
}

/**
 * Put a version in the photo's place. The picture it replaces is recorded first, so going back
 * is itself something that can be gone back on. Returns the version the photo was before.
 */
export async function restorePhotoVersion(
  historyDir: string,
  photoPath: string,
  id: string,
): Promise<{ previous: string; changed: boolean }> {
  const source = photoVersionPath(historyDir, id)
  if (!source || !existsSync(source))
    throw new PhotoVersionMissing('That version is no longer in this photo’s history.')
  if (path.extname(source).toLowerCase() !== path.extname(photoPath).toLowerCase()) {
    throw new PhotoVersionMissing('That version is a different kind of file from the photo.')
  }
  const previous = await recordCurrentVersion(historyDir, photoPath)
  if (previous === id) return { previous, changed: false }
  const { mode } = await stat(photoPath)
  const staged = path.join(path.dirname(photoPath), `.sky-edit-${randomUUID()}${path.extname(photoPath)}`)
  try {
    await copyFile(source, staged, constants.COPYFILE_FICLONE)
    await chmod(staged, mode & 0o777)
    await rename(staged, photoPath)
  } finally {
    await rm(staged, { force: true }).catch(() => {})
  }
  return { previous, changed: true }
}

/**
 * A photo was renamed: its history takes the new name too. When the new name already has history,
 * left by an earlier photo of that name, the versions join it. Each keeps its own file name.
 */
export async function movePhotoHistory(from: string, to: string): Promise<void> {
  if (from === to || !existsSync(from)) return
  await mkdir(path.dirname(to), { recursive: true })
  if (!existsSync(to)) {
    await rename(from, to)
    return
  }
  for (const name of await readdir(from)) {
    if (!existsSync(path.join(to, name))) await rename(path.join(from, name), path.join(to, name))
  }
}
