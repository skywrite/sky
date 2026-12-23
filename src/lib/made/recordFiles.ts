import { mkdir, readdir, rename, writeFile } from 'node:fs/promises'
import * as path from 'node:path'

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** An id is a file name and nothing more: it never reaches outside the records' folder. */
export const plainName = (id: string): boolean => id !== '' && id !== '.' && id !== '..' && path.basename(id) === id

/**
 * Write a new record as `<dir>/<id>.json` under an id no other record has, whatever the letters' case:
 * the folder can be copied to a disk that tells `Atlas` from `atlas` or to one that does not. The id is
 * claimed by creating the file, so two records made in one second each get their own.
 */
export async function claimRecord<T>(dir: string, base: string, record: (id: string) => T): Promise<T> {
  await mkdir(dir, { recursive: true })
  const taken = new Set((await readdir(dir)).map((name) => name.toLowerCase()))
  for (let suffix = 1; ; suffix++) {
    const id = suffix === 1 ? base : `${base}-${suffix}`
    if (taken.has(`${id}.json`.toLowerCase())) continue
    const claimed = record(id)
    try {
      await writeFile(path.join(dir, `${id}.json`), `${JSON.stringify(claimed, null, 2)}\n`, { flag: 'wx' })
      return claimed
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/** Move a record from one folder to another. False when there is no such record, or its name is taken there. */
export async function shiftRecord(id: string, from: string, to: string): Promise<boolean> {
  if (!plainName(id)) return false
  const name = `${id}.json`
  try {
    await mkdir(to, { recursive: true })
    // A rename would replace a record of the same name without a word.
    if ((await readdir(to)).some((taken) => taken.toLowerCase() === name.toLowerCase())) return false
    await rename(path.join(from, name), path.join(to, name))
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
  return true
}
