import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { hash, missing } from '#lib/jobs/files.ts'
import { hostLocal } from '../images.ts'
import { checkFolder, mountPaths, type Roots } from '../runtime.ts'

const run = promisify(execFile)
const version = '0.20.0'
// SHA256SUMS from the pinned upstream release. Verify the compressed file before unpacking.
const checksums = {
  arm64: '0962c515acd9fb6937a658e9d8505200f72a6a0c6a2d334c0290b8002377dfb7',
  x64: '21f0070ef2bc6f3da2e33c070628e3e026e5237ba5fcddb1f9e0e8cabdd809d5',
}

export async function present(file: string) {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}

async function restic(roots: Roots) {
  const arch = process.arch
  if (process.platform !== 'darwin' || (arch !== 'x64' && arch !== 'arm64'))
    throw new Error('Local Beam requires a Mac with SmolVM and APFS.')
  const name = 'restic_' + version + '_darwin_' + (arch === 'x64' ? 'amd64' : arch)
  const dir = join(hostLocal(roots), 'agent-images')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await checkFolder(dir)
  const binary = join(dir, name)
  if (await present(binary)) {
    if (!(await lstat(binary)).isFile()) throw new Error('Restore the original Restic binary in the image cache.')
    return binary
  }
  const temp = await mkdtemp(join(dir, '.restic-'))
  try {
    const download = await fetch(
      'https://github.com/restic/restic/releases/download/v' + version + '/' + name + '.bz2',
      {
        signal: AbortSignal.timeout(120_000),
      },
    )
    if (!download.ok) throw new Error('Could not download Restic. Check network access and retry.')
    const bytes = new Uint8Array(await download.arrayBuffer())
    if (hash(bytes) !== checksums[arch]) throw new Error('Restic download failed verification. Retry Beam.')
    const file = join(temp, name)
    await writeFile(file + '.bz2', bytes, { mode: 0o600 })
    await run('/usr/bin/bzip2', ['-d', file + '.bz2'])
    await chmod(file, 0o700)
    await rename(file, binary)
    return binary
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export const snapshotId = z.string().regex(/^[a-f0-9]{64}$/)

export async function repository(roots: Roots, dir: string) {
  const binary = await restic(roots)
  const repo = join(dir, 'repository')
  const key = join(dir, 'password')
  if (!(await present(key)) && !(await present(repo)))
    await writeFile(key, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  const info = await lstat(key).catch(() => null)
  if (!info?.isFile() || info.mode & 0o077 || !(await readFile(key, 'utf8')).match(/^[a-f0-9]{64}$/))
    throw new Error('Restore the private Beam password file with mode 600 before retrying.')
  // Ignore inherited RESTIC_* variables, credentials, hooks and the user's cache.
  const command = async (...args: string[]) => {
    const result = await run(binary, ['--no-cache', '--quiet', '--repo', repo, '--password-file', key, ...args], {
      env: { HOME: dir, PATH: '/usr/bin:/bin' },
      timeout: 3_600_000,
    })
    return result.stdout
  }
  if (await present(repo)) await checkFolder(repo)
  else await command('init')
  await command('cat', 'config')
  return async (payload: string, target: string) => {
    const source = await realpath(payload)
    const output = await command('--json', 'backup', '--host', 'sky', '--', source, ...(await mountPaths(roots)))
    const { snapshot_id: id } = z.object({ snapshot_id: snapshotId }).parse(JSON.parse(output))
    // The local guest reuses the live notebook and data mounts. Never write a snapshot over either.
    await command('restore', '--verify', '--target', target, id + ':' + source)
    return id
  }
}
