import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { parse } from 'jsonc-parser'
import { readJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import { DEFAULT_LAYOUT_PATTERN } from '#shared/nbfs/layout/registry.ts'
import { API_VERSION, SUPPORTED_QUEUES } from '../../web/protocol.ts'
import { git, gitText, isCommit } from './git.ts'
import { guestBinary, stageBun, type BunChange } from './guestBun.ts'
import type { ReadRecord } from './probe.ts'
import type { Installation } from './state.ts'

export interface Build {
  code: string
  home: string
  notebook: string
  cache: string
  bun: string
  runtime?: BunChange
  managed: boolean
  headless: boolean
  timezone: string
  layout: string
}

function safeConfig(home: string): {
  timezone?: unknown
  headless?: unknown
  nbfs?: { layout?: unknown }
  agent?: { name?: unknown; role?: unknown }
} {
  try {
    const file = path.join(skyLocalDir(home), 'config.jsonc')
    if (!existsSync(file)) return {}
    const parsed = parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function isManagedGuest(install: Installation, parsed: ReturnType<typeof safeConfig>): boolean {
  const uid = process.getuid?.()
  const name = typeof parsed.agent?.name === 'string' ? parsed.agent.name.trim() : ''
  const role = typeof parsed.agent?.role === 'string' ? parsed.agent.role.trim() : ''
  return (
    install.headless &&
    process.platform === 'linux' &&
    Boolean(uid) &&
    process.geteuid?.() === uid &&
    install.home === '/home/sky' &&
    install.code === '/home/sky/sky-app' &&
    install.notebook === '/home/sky/Sky' &&
    process.execPath === guestBinary(install.home) &&
    existsSync('/usr/local/bin/sky-boot') &&
    existsSync('/etc/sky-agent.conf') &&
    Boolean(name && role)
  )
}

export function build(install: Installation, code: string, home: string, notebook: string): Build {
  const parsed = safeConfig(install.home)
  const timezone =
    typeof parsed.timezone === 'string' && parsed.timezone.trim()
      ? parsed.timezone.trim()
      : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const layout =
    typeof parsed.nbfs?.layout === 'string' && parsed.nbfs.layout.trim()
      ? parsed.nbfs.layout.trim()
      : DEFAULT_LAYOUT_PATTERN
  return {
    code,
    home,
    notebook,
    cache: path.join(install.root, 'cache'),
    bun: process.execPath,
    managed: isManagedGuest(install, parsed),
    headless: install.headless,
    timezone,
    layout,
  }
}

/** Only reproduce the notebook layout and clock. No provider keys, local command
 * directories, cloud tokens, dotenv files or SSH agent reach the rehearsal. */
async function bun(build: Build, task: string, args: string[], signal?: AbortSignal, root = false) {
  const { code, home, notebook, cache } = build
  const settings = path.join(skyLocalDir(home), 'config.jsonc')
  await mkdir(path.dirname(settings), { recursive: true, mode: 0o700 })
  const config = JSON.stringify({ headless: build.headless, timezone: build.timezone, nbfs: { layout: build.layout } })
  await writeFile(settings, config, { flag: 'wx', mode: 0o600 }).catch(async (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || (await readFile(settings, 'utf8')) !== config) throw error
  })
  const env = {
    PATH: [path.dirname(build.bun), '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
    SKY_PRESERVE_PATH: '1',
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    SKY_CODE_DIR: code,
    SKY_DIR: notebook,
    SKY_DATA_DIR: path.join(home, 'data'),
    BUN_INSTALL_CACHE_DIR: cache,
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    CI: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
  try {
    return await promisify(execFile)(build.bun, ['--no-env-file', ...args], {
      cwd: root ? code : path.join(code, 'src'),
      env,
      timeout: 300_000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    })
  } catch {
    signal?.throwIfAborted()
    throw new Error(`${task} failed. Check the candidate build, locked dependencies and available disk space.`)
  }
}

export async function prepare(build: Build, signal?: AbortSignal, stage = stageBun) {
  const required = (await readFile(path.join(build.code, '.bun-version'), 'utf8')).trim()
  if (required !== Bun.version) {
    if (!build.managed) throw new Error(`This build requires Bun ${required}. Install that version before upgrading.`)
    const staged = await stage(build.home, required, process.arch, build.bun, signal)
    build.bun = staged.binary
    build.runtime = staged.change
  }
  for (const root of [false, true])
    await bun(build, root ? 'Workspace install' : 'Application install', ['install', '--frozen-lockfile'], signal, root)
}

export async function smoke(source: Build, signal?: AbortSignal) {
  // CLI discovery and synthetic phone requests must not write into either copy of the notebook.
  const build = { ...source, notebook: path.join(source.home, 'smoke') }
  await mkdir(build.notebook, { recursive: true, mode: 0o700 })
  const command = ['run', 'commands/command-runner.ts']
  const scan = await bun(build, 'Rebuilding the command manifest', [...command, 'cli/commands', '--rebuild'], signal)
  if (scan.stderr.includes('command scan: failed to import'))
    throw new Error('Some commands could not load. Review the candidate before upgrading.')
  const hello = await bun(build, 'CLI startup', [...command, 'test/hello'], signal)
  if (!hello.stdout.includes('Hello from the task runner!'))
    throw new Error('The candidate CLI did not start correctly.')
  const report = path.join(build.home, 'client.json')
  await bun(
    build,
    'Checking the web app, service worker and offline replay',
    ['run', 'lib/upgrade/clientProbe.ts', report],
    signal,
  )
  const client = await readJson<{ api: number; queue: number[]; build: string; layout: string; headless: boolean }>(
    report,
  )
  if (client && (client.layout !== source.layout || client.headless !== source.headless))
    throw new Error('This build changed the notebook layout or operating mode. Check configuration before upgrading.')
  if (
    !client ||
    !/^[a-f0-9]{64}$/.test(client.build) ||
    client.api !== API_VERSION ||
    !Array.isArray(client.queue) ||
    SUPPORTED_QUEUES.some((n) => !client.queue.includes(n))
  ) {
    throw new Error(
      'The proposed build cannot confirm support for existing offline edits. Review client compatibility.',
    )
  }
}

export async function probe(build: Build, signal?: AbortSignal) {
  const report = path.join(build.home, 'read.json')
  await bun(build, 'Reading the notebook', ['run', 'lib/upgrade/probe.ts', report], signal)
  const records = await readJson<ReadRecord[]>(report)
  if (!Array.isArray(records)) throw new Error('The build did not verify its notebook reader.')
  return records
}

export async function withCandidate<T>(
  install: Installation,
  target: string,
  dir: string,
  run: (code: string) => Promise<T>,
  signal?: AbortSignal,
) {
  if (!isCommit(target)) throw new Error('A full Git revision is required.')
  const code = path.join(dir, 'candidate')
  try {
    const added = await git(install.code, ['worktree', 'add', '--detach', code, target], 120_000, signal)
    if (!added.success || (await gitText(code, 'rev-parse', 'HEAD')) !== target)
      throw new Error('Could not prepare the pinned Git worktree.')
    return await run(code)
  } finally {
    // Only the disposable worktree created under this attempt's private directory.
    await git(install.code, ['worktree', 'remove', '--force', code], 120_000)
  }
}
