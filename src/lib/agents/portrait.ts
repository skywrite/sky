import { randomUUID } from 'node:crypto'
import { constants, lstatSync } from 'node:fs'
import { open, rename, writeFile, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { isChatPng } from './image.ts'

// The host's registration and the guest's copy are both outside the writable mounts.
export const portraitPath = (local: string) => path.join(local, 'portrait.png')
export const maxPortraitBytes = 8 * 1024 * 1024

export function validPortrait(bytes: Buffer) {
  return bytes.length <= maxPortraitBytes && isChatPng(bytes)
}

/** Prepare the replacement before moving the old portrait to the owner's Trash. */
export async function replacePortrait(local: string, bytes: Buffer | null, trash: (source: string) => Promise<string>) {
  const path = portraitPath(local)
  const current = lstatSync(path, { throwIfNoEntry: false })
  if (current && !current.isFile()) throw new Error('The portrait is not a regular file.')
  const temp = path + '.' + randomUUID() + '.tmp'
  if (bytes) await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
  try {
    const previous = current && (await trash(path))
    if (bytes) {
      try {
        await rename(temp, path)
      } catch (error) {
        if (previous) await rename(previous, path)
        throw error
      }
    }
  } finally {
    if (bytes) await unlink(temp).catch(() => {})
  }
}

export function portraitVersion(local: string) {
  try {
    const photo = lstatSync(portraitPath(local))
    if (photo.isFile() && photo.size <= maxPortraitBytes) return photo.mtimeMs
  } catch {
    // A profile without a readable portrait shows its initial.
  }
  return undefined
}

export function readPortrait(local: string) {
  return readPortraitFile(portraitPath(local))
}

export async function readPortraitFile(filePath: string) {
  const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  if (!file) return null
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxPortraitBytes) return null
    const bytes = await file.readFile()
    return validPortrait(bytes) ? bytes : null
  } finally {
    await file.close()
  }
}
