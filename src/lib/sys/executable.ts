import { execFile as execFileCb } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

/** Check availability without starting the executable. */
export async function hasExecutable(name: string): Promise<boolean> {
  return (await resolveExecutablePath(name)) !== null
}

/**
 * Run an executable directly, passing arguments without shell expansion.
 * Environment overrides apply only to the child. Check `success` for both launch failures and nonzero exits.
 */
export async function runExecutable(
  name: string,
  args: string[] = [],
  options: {
    env?: Record<string, string>
    signal?: AbortSignal
    timeout?: number
    maxBuffer?: number
    killSignal?: NodeJS.Signals
  } = {},
): Promise<{ success: boolean; code: number; stdout: string; stderr: string }> {
  try {
    const execOptions = { ...options, ...(options.env ? { env: { ...process.env, ...options.env } } : {}) }
    const { stdout, stderr } = await execFile(name, args, execOptions)

    return {
      success: true,
      code: 0,
      stdout: stdout ?? '',
      stderr: stderr ?? '',
    }
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string; message?: string }
    // Launch failures such as ENOENT have a string errno and empty stderr.
    // Only the error message explains why the process couldn't start.
    const neverStarted = typeof err.code === 'string'
    return {
      success: false,
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: neverStarted ? (err.message ?? 'Unknown error') : (err.stderr ?? err.message ?? 'Unknown error'),
    }
  }
}

/** Parse stdout as JSON, returning null on failure or invalid JSON. */
export async function runExecutableJSON<T = unknown>(name: string, args: string[] = []): Promise<T | null> {
  const result = await runExecutable(name, args)

  if (!result.success) {
    return null
  }

  try {
    return JSON.parse(result.stdout) as T
  } catch {
    return null
  }
}

async function isExecutable(file: string) {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** Return the first executable on PATH, or validate an absolute path. A missing executable returns null. */
export async function resolveExecutablePath(
  name: string,
  {
    platform = process.platform,
    env = process.env,
    executable = isExecutable,
  }: {
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    executable?: (file: string) => Promise<boolean>
  } = {},
): Promise<string | null> {
  if (!name || name.includes('\0')) return null
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const absolute = path.isAbsolute(name)
  if (!absolute && path.basename(name) !== name) return null

  let extensions = ['']
  if (windows) {
    const allowed = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter((ext) => /^\.\w+$/.test(ext))
    if (!allowed.some((ext) => name.toLowerCase().endsWith(ext.toLowerCase()))) extensions = allowed
  }
  const search = env.PATH ?? (windows ? env.Path : '') ?? ''
  for (const dir of absolute ? [''] : search.split(path.delimiter)) {
    if (!absolute && !path.isAbsolute(dir)) continue
    const base = absolute ? name : path.join(dir, name)
    for (const ext of extensions) {
      const file = base + ext
      if (await executable(file)) return file
    }
  }
  return null
}
