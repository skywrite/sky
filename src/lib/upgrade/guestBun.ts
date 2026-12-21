import { execFile } from 'node:child_process'
import { chmod, lstat, mkdir, readFile, realpath, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { hashFile } from './notebook.ts'

export interface BunChange {
  version: string
  before: string
  after: string
}

export const guestBinary = (home: string) => join(home, '.bun', 'bin', 'bun')
const exec = promisify(execFile)
const env = { PATH: '/usr/bin:/bin' }

async function download(url: string, file: string, signal?: AbortSignal) {
  await exec(
    '/usr/bin/curl',
    [
      '-qfsSL',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--retry',
      '2',
      '--max-time',
      '120',
      '--max-filesize',
      '268435456',
      '-o',
      file,
      url,
    ],
    { env, signal, timeout: 180_000 },
  )
}

// All downloads and extraction stay in the disposable rehearsal. Use only the pinned
// release's single Linux executable, without an installer, shell or inherited credentials.
export async function stageBun(
  home: string,
  version: string,
  arch: string,
  active: string,
  signal?: AbortSignal,
  fetchFile = download,
) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || version.length > 32)
    throw new Error('The candidate must pin an exact stable Bun version.')
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('Unsupported Linux architecture for the Bun update.')
  const before = await hashFile(active)
  if (!before || (await realpath(active)) !== active) throw new Error('Check the managed guest’s Bun installation.')
  const asset = 'bun-linux-' + (arch === 'arm64' ? 'aarch64' : 'x64')
  const release = 'https://github.com/oven-sh/bun/releases/download/bun-v' + version + '/'
  const dir = join(home, 'bin')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const sums = join(home, 'SHASUMS256.txt')
  const archive = join(home, asset + '.zip')
  const binary = join(dir, 'bun')
  try {
    await fetchFile(release + 'SHASUMS256.txt', sums, signal)
    const matches = (await readFile(sums, 'utf8')).split(/\r?\n/).filter((line) => line.endsWith('  ' + asset + '.zip'))
    const expected = matches[0]?.split(' ')[0]
    if (matches.length !== 1 || !expected || !/^[a-f0-9]{64}$/.test(expected))
      throw new Error('The release has no unique checksum for ' + asset + '.')
    await fetchFile(release + asset + '.zip', archive, signal)
    if ((await hashFile(archive)) !== expected) throw new Error('The downloaded archive failed its checksum.')
    await exec('/usr/bin/unzip', ['-nqj', archive, asset + '/bun', '-d', dir], { env, signal, timeout: 30_000 })
    if (!(await lstat(binary)).isFile()) throw new Error('Expected a regular Bun executable.')
    await chmod(binary, 0o755)
    const { stdout } = await exec(binary, ['--version'], {
      cwd: home,
      env: { ...env, HOME: home },
      signal,
      timeout: 10_000,
    })
    const after = await hashFile(binary)
    if (!after || stdout.trim() !== version) throw new Error('The executable does not match the requested version.')
    return { binary, change: { version, before, after } }
  } catch (error) {
    signal?.throwIfAborted()
    const reason =
      error instanceof Error && !('code' in error) ? error.message : 'Check GitHub release access and free space.'
    throw new Error(`Could not prepare Bun ${version} in the agent VM. ${reason}`, { cause: error })
  }
}

// The updater and watcher keep running on the old inode. An atomic rename leaves
// the supervisor a working executable at its usual path even across a power loss.
export async function switchBun(
  home: string,
  snapshot: string,
  change: BunChange,
  forward: boolean,
  checkOnly = false,
) {
  const active = guestBinary(home)
  const current = await hashFile(active)
  const next = forward ? change.after : change.before
  if (current === next) return
  if (current !== (forward ? change.before : change.after) || (await realpath(active)) !== active)
    throw new Error('The agent’s Bun installation changed outside Sky. Inspect it before continuing.')
  const source = join(snapshot, forward ? 'bun-next' : 'bun-previous')
  if ((await hashFile(source)) !== next) throw new Error('The saved Bun executable is missing or damaged.')
  if (!checkOnly) await rename(source, active)
}

export async function verifyServiceBun(home: string, pid: number) {
  const active = await stat(guestBinary(home))
  const running = await stat('/proc/' + pid + '/exe')
  if (active.dev !== running.dev || active.ino !== running.ino)
    throw new Error('The agent service started with a different Bun executable.')
}
