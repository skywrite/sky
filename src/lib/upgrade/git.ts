import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { runExecutable } from '#lib/sys/executable.ts'

const MAIN = 'refs/remotes/origin/main'
export const lookupTimeoutMs = 15_000
export const fetchTimeoutMs = 120_000
export const isCommit = (value: string) => /^[a-f0-9]{40}$/.test(value)

export function git(dir: string, args: string[], timeout = 30_000, signal?: AbortSignal) {
  if (
    ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'].some(
      (key) => process.env[key],
    )
  )
    throw new Error('Run Sky outside Git hooks and without overrides for the checkout or index.')
  return runExecutable('git', ['-C', dir, '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args], {
    timeout,
    signal,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=5',
    },
  })
}

/** A clean status can hide local changes or an in-progress merge with no content changes. */
export async function checkoutHazard(code: string) {
  const [dir, files] = await Promise.all([
    gitText(code, 'rev-parse', '--absolute-git-dir'),
    gitText(code, 'ls-files', '-v', '-z'),
  ])
  if (
    [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'BISECT_START',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
      'index.lock',
    ].some((name) => existsSync(path.join(dir, name)))
  )
    return 'Finish the Git operation in progress before upgrading.'
  if (files.split('\0').some((line) => /^[a-zS] /.test(line)))
    return 'Git is hiding tracked files. Check sparse checkout, skip-worktree and assume-unchanged settings.'
  return null
}

export async function gitText(dir: string, ...args: string[]) {
  const result = await git(dir, args)
  if (!result.success) throw new Error(`Git ${args[0]} failed. Check the checkout and its history.`)
  return result.stdout.trimEnd()
}

export interface Revision {
  sha: string
  version: string
  date: string
  committedAt: number
}

export async function revision(dir: string, ref: string): Promise<Revision | null> {
  const result = await git(dir, ['log', '-1', '--format=%H%x09%h%x09%cs%x09%ct', ref, '--'])
  const [sha, version, date, seconds] = result.stdout.trim().split('\t')
  const committedAt = Number(seconds) * 1000
  return result.success && isCommit(sha) && version && date && Number.isSafeInteger(committedAt)
    ? { sha, version, date, committedAt }
    : null
}

// Git's stderr can contain a private remote URL, credentials or paths. Only these
// categories and fixed messages may cross the boundary into saved updater state.
const remoteMessages = {
  dns: 'Sky could not resolve the Git host.',
  timeout: 'The connection to the Git host timed out.',
  server: 'The Git host is temporarily unavailable.',
  network: 'Sky could not connect to the Git host.',
  access: 'Git authentication failed. Check the credentials and repository access for origin.',
  branch: 'The main branch is missing on origin. Check the remote and branch name.',
  repository: 'Git could not open the repository. Check the origin URL and repository access.',
  trust: 'Git could not verify the host. Check the certificate or SSH host key.',
  unknown: 'Sky could not read origin/main.',
}
export type RemoteFailure = keyof typeof remoteMessages

export function classifyRemoteFailure(stderr: string): RemoteFailure {
  if (/couldn't find remote ref/i.test(stderr)) return 'branch'
  if (/could not resolve|name or service not known|name resolution|nodename nor servname/i.test(stderr)) return 'dns'
  if (/timed? ?out|timeout/i.test(stderr)) return 'timeout'
  if (/returned error: (?:5\d\d|429)|rate limit|service unavailable|bad gateway/i.test(stderr)) return 'server'
  if (
    /authentication failed|permission denied \(publickey|could not read (?:username|password)|returned error: 40[13]|access denied/i.test(
      stderr,
    )
  )
    return 'access'
  if (/repository .*not found|does not appear to be a git repository|no such remote|returned error: 404/i.test(stderr))
    return 'repository'
  if (/certificate|host key verification failed|host identification has changed/i.test(stderr)) return 'trust'
  if (
    /failed to connect|couldn't connect|connection (?:refused|reset|closed)|network is unreachable|no route to host|early eof/i.test(
      stderr,
    )
  )
    return 'network'
  return 'unknown'
}

export class RemoteHeadError extends Error {
  readonly retryable: boolean
  constructor(
    readonly kind: RemoteFailure,
    readonly operation: 'lookup' | 'fetch',
  ) {
    const retryable = !['access', 'branch', 'repository', 'trust'].includes(kind)
    super(remoteMessages[kind] + (retryable ? ' Check the connection to origin. Sky will retry automatically.' : ''))
    this.retryable = retryable
  }
}

async function remoteGit(
  dir: string,
  args: string[],
  timeout: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; failure?: RemoteFailure }> {
  const deadline = AbortSignal.timeout(timeout)
  // Keep execFile's timeout as a fallback. A policy cancellation must never count as a network failure.
  const result = await git(dir, args, timeout + 1000, signal ? AbortSignal.any([signal, deadline]) : deadline)
  signal?.throwIfAborted()
  if (deadline.aborted) return { stdout: '', failure: 'timeout' }
  if (result.success) return { stdout: result.stdout }
  if (args[0] === 'ls-remote' && result.code === 2) return { stdout: '', failure: 'branch' }
  return { stdout: '', failure: classifyRemoteFailure(result.stderr) }
}

export async function remoteHead(dir: string, signal?: AbortSignal): Promise<string> {
  const result = await remoteGit(
    dir,
    ['ls-remote', '--exit-code', 'origin', 'refs/heads/main'],
    lookupTimeoutMs,
    signal,
  )
  const sha = /^([a-f0-9]{40})\s+refs\/heads\/main$/.exec(result.stdout.trim())?.[1]
  if (result.failure || !sha) throw new RemoteHeadError(result.failure ?? 'unknown', 'lookup')
  return sha
}

export async function compareMain(dir: string, timeout = 8000, signal?: AbortSignal) {
  // Only refresh the tracking ref. Never replace the user's FETCH_HEAD.
  const fetched = await remoteGit(
    dir,
    [
      'fetch',
      '--no-tags',
      '--no-prune',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      'origin',
      `+refs/heads/main:${MAIN}`,
    ],
    timeout,
    signal,
  )
  const [head, origin] = await Promise.all([revision(dir, 'HEAD'), revision(dir, MAIN)])
  let counts: { ahead: number; behind: number } | null = null
  if (head && origin) {
    if (head.sha === origin.sha) counts = { ahead: 0, behind: 0 }
    else if ((await git(dir, ['merge-base', head.sha, origin.sha])).success) {
      const result = await git(dir, ['rev-list', '--left-right', '--count', `${head.sha}...${origin.sha}`, '--'])
      const match = /^(\d+)\s+(\d+)$/.exec(result.stdout.trim())
      if (result.success && match) counts = { ahead: Number(match[1]), behind: Number(match[2]) }
    }
  }
  return { head, origin, cached: !!fetched.failure, counts, failure: fetched.failure }
}
