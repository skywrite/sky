import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { lstat, mkdir, open, readFile, readlink, rename, stat, symlink, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'

export const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')
export const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

export class FileError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message)
    this.name = 'FileError'
  }
}

export async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (missing(error)) return undefined
    throw error
  }
}

export async function atomicWrite(file: string, content: string, options?: { sync?: boolean }): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(content, 'utf8')
    if (shouldSyncWrites(options?.sync)) await handle.sync()
    await handle.close()
    await rename(temp, file)
  } finally {
    await handle.close()
    await unlink(temp).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
  }
}

/** Production writes always fsync; tests skip fsync by default unless `{ sync: true }` is explicitly passed. */
export function shouldSyncWrites(override?: boolean): boolean {
  if (override !== undefined) return override
  if (process.env.SKY_TEST_NO_FSYNC === '1') return false
  return process.env.NODE_ENV !== 'test'
}

/** A VM counts processes from 1 again on every boot, so after a crash the new service can have the number of the old one.
 * Linux names each boot: save it with the number and pass it as `startedIn`. On a Mac the number has to do. */
const bootFile = '/proc/sys/kernel/random/boot_id'
export const boot = existsSync(bootFile) ? readFileSync(bootFile, 'utf8').trim() : undefined

export function isProcessAlive(pid: number, startedIn?: string): boolean {
  if (startedIn && startedIn !== boot) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export const ownerToken = (): string => `${process.pid}:${boot ? boot + '-' : ''}${randomUUID()}`

export function ownerAlive(token: string): boolean {
  const [pid, id] = token.split(':')
  return isProcessAlive(Number(pid), id.slice(0, -37)) // Whatever precedes the dash and the UUID.
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

/** Atomic: the file is whole or unchanged. `space` pretty-prints a file meant to be read, with a final newline. */
export async function writeJson(
  file: string,
  value: unknown,
  space?: number,
  options?: { sync?: boolean },
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(value, null, space) + (space ? '\n' : ''), 'utf8')
    if (shouldSyncWrites(options?.sync)) await handle.sync()
    await handle.close()
    await rename(temporary, file)
  } finally {
    await handle.close()
    await unlink(temporary).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
  }
}

/**
 * Rename a file to a name that must still be free. Anything holding the name throws `EEXIST`, as it does with `link`,
 * including a broken symlink. Writers that can race for the same name need a lock around this.
 */
export async function renameIfFree(from: string, to: string): Promise<void> {
  const taken = await lstat(to).then(
    () => true,
    (error: unknown) => {
      if (missing(error)) return false
      throw error
    },
  )
  if (taken)
    throw Object.assign(new Error(`EEXIST: file already exists, rename '${from}' -> '${to}'`), { code: 'EEXIST' })
  await rename(from, to)
}

/**
 * Callers name locks beside their records. Keep PID symlinks out of both portable trees.
 * The full path distinguishes two notebooks or data roots with the same relative filenames.
 * Explicit local paths (including the upgrade gate and temporary test stores) stay in place.
 */
export async function localLockPath(key: string): Promise<string> {
  const absolute = path.resolve(key)
  const inside = (root: string) => {
    const relative = path.relative(root, absolute)
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  // Standalone recovery has to open its local locks even if the installed config cannot load.
  if (inside(DIR_SKY_LOCAL)) return key
  const { DIR_USER_DATA, DIR_BASE } = await import('#config')
  if (!inside(DIR_USER_DATA) && !inside(DIR_BASE)) return key
  return path.join(DIR_SKY_LOCAL, 'locks', createHash('sha256').update(absolute).digest('hex'))
}

/** Short cross-process transactions keyed by the logical lock directory. */
export async function withProcessLock<T>(key: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await localLockPath(key)
  return withProcessLockAt(dir, () => run(dir))
}

/** Use the launcher's resolved directory even when the worker has its own storage overrides. */
export async function withProcessLockAt<T>(dir: string, run: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const token = ownerToken()
  let file = path.join(dir, 'owner')
  const readOwner = async (entry: string): Promise<string | null> =>
    readlink(entry).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
  for (let attempt = 0; attempt < 400; attempt++) {
    try {
      // The owner appears atomically, even if the process dies immediately afterwards.
      await symlink(token, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const owner = await readOwner(file)
      if (!owner) continue
      if (!/^\d+:[a-f0-9-]+$/.test(owner)) throw new Error('Invalid process lock owner.')
      const successor = path.join(dir, createHash('sha256').update(owner).digest('hex'))
      const retired = `${successor}.retired`
      if ((await readOwner(retired)) === owner || !ownerAlive(owner)) {
        // Never unlink a stale lock: two reapers could delete a new owner's lock.
        // Its immutable token instead selects one shared successor for all contenders.
        // Re-read after the death probe: the old owner may have released before exiting.
        if ((await readOwner(file)) !== owner) continue
        await symlink(owner, retired).catch((problem: unknown) => {
          if ((problem as NodeJS.ErrnoException).code !== 'EEXIST') throw problem
        })
        file = successor
        continue
      }
      await delay(25)
      continue
    }
    try {
      return await run()
    } finally {
      await unlink(file)
    }
  }
  throw new Error('Background job state is busy. Try again in a moment.')
}

/** Cross-process lock keyed by a logical path; portable keys map to local machine locks outside synced trees. */
export async function withLock<T>(key: string, run: () => Promise<T>, wait = true): Promise<T> {
  const file = await localLockPath(key)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const token = ownerToken()
  const readOwner = async (): Promise<string | undefined> => {
    try {
      return await readlink(file)
    } catch (error) {
      if (missing(error)) return undefined
      if ((error as NodeJS.ErrnoException).code === 'EINVAL') return readOptional(file)
      throw error
    }
  }
  for (let attempt = 0; attempt < (wait ? 100 : 2); attempt++) {
    try {
      // The owner and the lock appear atomically, including if the process dies immediately afterwards.
      await symlink(token, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const owner = await readOwner()
      if (owner && /^\d+:/.test(owner) && !ownerAlive(owner)) {
        // Serialize stale-lock cleanup: a second reaper must re-read after
        // the first removes the dead owner and a new caller acquires it.
        await withProcessLock(`${file}.reap`, async () => {
          if ((await readOwner()) !== owner) return
          await unlink(file).catch((problem: unknown) => {
            if (!missing(problem)) throw problem
          })
        })
        continue
      }
      if (!wait) break
      await new Promise((resolve) => setTimeout(resolve, 25))
      continue
    }
    try {
      return await run()
    } finally {
      if ((await readOwner()) === token) await unlink(file)
    }
  }
  throw new FileError('Sky is already working on this file. Try again in a moment.', 409)
}

/** Refuse symlinks and traversal before reading notebook paths supplied by saved content. */
export async function notebookFile(root: string, relative: string): Promise<string> {
  const absolute = path.resolve(root, relative)
  const rel = path.relative(root, absolute)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new FileError('Invalid notebook path.')
  let cursor = root
  for (const part of rel.split(path.sep)) {
    cursor = path.join(cursor, part)
    if ((await lstat(cursor)).isSymbolicLink()) throw new FileError('Sky does not follow symbolic links.')
  }
  if (!(await stat(absolute)).isFile()) throw new FileError('Expected a saved file.')
  return absolute
}
