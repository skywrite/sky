import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { hash } from '#lib/outbox/files.ts'
import { runCommand } from '#lib/sys/command.ts'
import { readableWorkstreamId, workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { logEvent } from './broker/state.ts'
import { AgentError } from './host.ts'
import { checkFolder, vmName, type machine } from './runtime.ts'

const repoName = z
  .string()
  .trim()
  .max(140)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/)
  .refine((name) => !name.endsWith('.git'))
const id = z.string().regex(/^\d{4}-\d\d-\d\d_\d{6}_[a-zA-Z0-9-]+$/)
const sha = z.string().regex(/^[0-9a-f]{40}$/)
const connection = z.strictObject({
  id,
  name: repoName,
  base: sha,
  branch: z.string().min(1).max(255),
  sent: z.record(z.string(), z.object({ branch: z.string(), number: z.number().int().positive().optional() })),
})
type Repository = z.infer<typeof connection>
const owner = z.strictObject({ registration: z.string().min(1).max(128) })
export const repositoryAction = z.discriminatedUnion('action', [
  owner.extend({ action: z.literal('connect'), name: repoName }),
  owner.extend({ action: z.literal('disconnect'), id }),
  owner.extend({ action: z.literal('review'), id }),
  owner.extend({
    action: z.literal('publish'),
    id,
    review: z.string().regex(/^[0-9a-f]{64}$/),
    title: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[^\r\n\0]+$/),
  }),
])
export type RepositoryAction = z.infer<typeof repositoryAction>
export type RepositoryReport = {
  entries: Repository[]
  review?: { id: string; diff: string; digest: string; branch: string }
}
type Command = ReturnType<typeof machine>['command']
const remote = (name: string) => 'https://github.com/' + name + '.git'
const gitEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GH_PROMPT_DISABLED: '1',
  LC_ALL: 'C',
}
const gitOptions = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'credential.helper=',
  '-c',
  'credential.helper=!gh auth git-credential',
  '-c',
  'http.followRedirects=false',
]
async function git(dir: string, args: string[], message: string) {
  if (
    ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_CONFIG_COUNT'].some(
      (key) => process.env[key],
    )
  )
    throw new AgentError('Start Sky outside Git hooks to manage agent repositories.')
  const result = await runCommand('git', ['-C', dir, ...gitOptions, ...args], {
    env: gitEnv,
    timeout: 120000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (!result.success) throw new AgentError(message)
  return result.stdout
}

const guest = ['exec', '--name', vmName, '--user', 'sky', '--env', 'HOME=/home/sky', '--', '/bin/bash', '-euc']
const install = `
  mkdir -p "$HOME/code"
  mkdir "$HOME/code/$1"
  cd "$HOME/code/$1"
  git init -q
  tar -xf "$2" -C .git
  git read-tree --reset -u HEAD
  test "$(git rev-parse HEAD)" = "$3"
`
const inspect = `
  cd "$HOME/code/$1"
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  export GIT_INDEX_FILE="$dir/index"
  git read-tree "$2"
  git add -A
  git diff --cached --no-ext-diff --no-textconv --no-renames --binary "$2" --
`

async function transfer(dir: string, repo: Repository, command: Command) {
  const archive = join(dir, 'transfer.tar')
  const tmp = '/tmp/sky-' + randomUUID() + '.tar'
  try {
    // Only Git objects and references cross into Linux. No host .git/config, credential helper or checkout.
    const base = join(dir, 'base')
    const files = await readdir(base)
    const optional = ['packed-refs', 'shallow'].filter((file) => files.includes(file))
    const tar = await runCommand('tar', ['-cf', archive, '-C', base, 'HEAD', 'objects', 'refs', ...optional], {
      env: { COPYFILE_DISABLE: '1' },
      timeout: 120000,
    })
    if (!tar.success) throw new Error()
    await command(['cp', '--mode', '644', archive, vmName + ':' + tmp], 120000)
    await command([...guest, install, 'sky-checkout', repo.id, tmp, repo.base], 120000)
  } catch {
    throw new AgentError(
      'Could not copy ' + repo.name + ' into the agent. Check free space and retry. No GitHub access was granted.',
    )
  } finally {
    await rm(archive, { force: true })
    await command(['exec', '--name', vmName, '--', '/bin/rm', '-f', '--', tmp]).catch(() => {})
  }
}

/** The VM supplies an untrusted patch. Rebuild the review from a clean, host-only Git index.
 * No checkout, hook, project command, Git configuration or remote supplied by the VM runs on the host. */
export async function reviewPatch(dir: string, base: string, patch: string) {
  const message = 'Could not reproduce the edit against the shared revision. Check the working copy and review again.'
  if (Buffer.byteLength(patch) > 1024 * 1024 || patch.includes('\uFFFD') || /^GIT binary patch$/m.test(patch))
    throw new AgentError('Review supports text changes up to 1 MB. Review larger changes and binary files manually.')
  if (!patch.trim()) return
  const file = join(dir, 'changes.patch')
  await writeFile(file, patch, { mode: 0o600 })
  const repo = join(dir, 'base')
  try {
    await git(repo, ['read-tree', base], message)
    await git(repo, ['apply', '--cached', '--whitespace=nowarn', file], message)
    const tree = sha.parse((await git(repo, ['write-tree'], message)).trim())
    const diff = await git(
      repo,
      [
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--full-index',
        '--submodule=short',
        base,
        tree,
        '--',
      ],
      message,
    )
    if (!diff.trim()) return
    if (diff.includes('\uFFFD') || /^Binary files /m.test(diff) || /[\u202a-\u202e\u2066-\u2069]/u.test(diff))
      throw new AgentError(
        'This diff contains binary data or directional controls that cannot be safely displayed. Review it manually.',
      )
    return { tree, diff }
  } finally {
    await rm(file, { force: true })
  }
}

async function prepareCommit(dir: string, repo: Repository, tree: string, title: string) {
  const source = join(dir, 'base')
  return sha.parse(
    (
      await git(
        source,
        [
          '-c',
          'user.name=Sky',
          '-c',
          'user.email=sky@users.noreply.github.com',
          'commit-tree',
          tree,
          '-p',
          repo.base,
          '-m',
          title,
        ],
        'Could not prepare the reviewed commit. Nothing was pushed.',
      )
    ).trim(),
  )
}

async function draft(repo: Repository, branch: string, title: string) {
  const result = await runCommand(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      'repos/' + repo.name + '/pulls',
      '-f',
      'title=' + title,
      '-f',
      'head=' + branch,
      '-f',
      'base=' + repo.branch,
      '-F',
      'draft=true',
      '--jq',
      '.number',
    ],
    { timeout: 30000, env: gitEnv },
  )
  const number = Number(result.stdout)
  if (!result.success || !Number.isSafeInteger(number) || number <= 0)
    throw new AgentError(
      'Pushed ' +
        branch +
        ' to ' +
        repo.name +
        '. Could not confirm the draft pull request. Check GitHub before opening one manually.',
    )
  return number
}

export async function repositories(
  local: string,
  registration: string,
  command?: Command,
  input?: RepositoryAction,
  github = { remote, draft },
): Promise<RepositoryReport> {
  const root = join(local, 'repositories')
  const file = join(root, 'connections.json')
  if (input && input.registration !== registration) throw new AgentError('This agent has changed. Reopen its profile.')
  await mkdir(root, { recursive: true, mode: 0o700 })
  await checkFolder(root)
  const entries = z.array(connection).parse((await readJson(file)) ?? [])
  if (!input) return { entries }
  if (input.action === 'disconnect') {
    const remaining = entries.filter((r) => r.id !== input.id)
    await writeJson(file, remaining)
    if (remaining.length !== entries.length)
      await logEvent(local, 'work', 'complete', 'Disconnected repository copy · ' + input.id, undefined, {
        actor: 'owner',
        operation: 'disconnect repository',
        evidence: 'confirmed',
      }).catch(() => {})
    return { entries: remaining }
  }
  if (!command) throw new AgentError('Start the agent before working with its repositories.')
  if (input.action === 'connect') {
    const name = repoName.parse(input.name)
    if (entries.some((r) => r.name.toLowerCase() === name.toLowerCase()))
      throw new AgentError(name + ' is already connected. Review its existing checkout first.')
    const base = readableWorkstreamId({ title: name.replace('/', '-') }, workstreamIdentityTime()).replace(
      /_(\d\d)-(\d\d)-(\d\d)_/,
      '_$1$2$3_',
    )
    let key = base
    for (let index = 2; ; index++) {
      try {
        await mkdir(join(root, key), { mode: 0o700 })
        break
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        key = base + '-' + index
      }
    }
    const dir = join(root, key)
    const message =
      'Could not read ' + name + '. Check the repository name and sign in to GitHub CLI on the host with gh auth login.'
    await git(
      dir,
      ['clone', '--bare', '--single-branch', '--no-tags', '--depth=1', '--template=', github.remote(name), 'base'],
      message,
    )
    const source = join(dir, 'base')
    const repo = connection.parse({
      id: key,
      name,
      base: (await git(source, ['rev-parse', 'HEAD'], message)).trim(),
      branch: (await git(source, ['symbolic-ref', '--short', 'HEAD'], message)).trim(),
      sent: {},
    })
    await transfer(dir, repo, command)
    entries.push(repo)
    await writeJson(file, entries)
    await logEvent(local, 'work', 'complete', 'Shared repository copy · ' + name, undefined, {
      actor: 'owner',
      operation: 'connect repository',
      target: name,
      receipt: repo.base,
      evidence: 'confirmed',
    }).catch(() => {})
    return { entries }
  }
  const repo = entries.find((r) => r.id === input.id)
  if (!repo) throw new AgentError('The repository is no longer connected. Refresh the profile.')
  const dir = join(root, repo.id)
  await checkFolder(dir)
  await checkFolder(join(dir, 'base'))
  const patch = await command([...guest, inspect, 'sky-review', repo.id, repo.base], 30000).catch(() => {
    throw new AgentError(
      'Could not read changes in ' +
        repo.name +
        '. Check the checkout, size of the diff and available space inside the VM.',
    )
  })
  const preview = await reviewPatch(dir, repo.base, patch)
  if (!preview) throw new AgentError('No local changes in ' + repo.name + '. Nothing was published.')
  const { diff, tree } = preview
  const digest = hash(JSON.stringify([registration, repo.id, repo.base, tree, diff]))
  const branch = 'sky/' + digest.slice(0, 16)
  if (input.action === 'review') return { entries, review: { id: repo.id, diff, digest, branch } }
  if (input.review !== digest)
    throw new AgentError(
      'The files changed after review. Review the latest diff before publishing. Nothing was pushed.',
    )
  if (repo.sent[digest])
    throw new AgentError(
      'Publication was already requested. Check ' + branch + ' on GitHub before taking further action.',
    )
  const commit = await prepareCommit(dir, repo, tree, input.title)
  const ref = 'refs/heads/' + branch
  const approval = {
    actor: 'owner',
    operation: 'publish draft pull request',
    target: repo.name,
    approval: digest,
  } as const
  const started = await logEvent(
    local,
    'work',
    'started',
    'Approved draft pull request · ' + repo.name + ' · ' + branch,
    undefined,
    approval,
  )
  // Record the attempt before the first network write. A dropped response can hide a successful push.
  repo.sent[digest] = { branch }
  await writeJson(file, entries)
  try {
    // An empty lease only accepts an absent remote branch. Never update an existing branch.
    await git(
      join(dir, 'base'),
      ['push', '--force-with-lease=' + ref + ':', github.remote(repo.name), commit + ':' + ref],
      'Could not confirm the push to ' + branch + '. Check GitHub for the branch and verify your write access.',
    )
    repo.sent[digest].number = await github.draft(repo, branch, input.title)
    await writeJson(file, entries)
  } catch (error) {
    await logEvent(local, 'work', 'failed', 'Check GitHub for ' + repo.name + ' · ' + branch, started.id, {
      ...approval,
      trace: started.id,
      evidence: 'unconfirmed',
    }).catch(() => {})
    throw error
  }
  const receipt = repo.name + '#' + repo.sent[digest].number
  await logEvent(local, 'work', 'complete', 'Opened draft pull request · ' + receipt, started.id, {
    ...approval,
    trace: started.id,
    evidence: 'confirmed',
    receipt,
  }).catch(() => {})
  return { entries }
}
