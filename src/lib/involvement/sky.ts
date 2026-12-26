import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewPatch } from '#lib/agents/repositories.ts'
import { missing } from '#lib/jobs/files.ts'
import { runCommand } from '#lib/sys/command.ts'
import { checkoutHazard, gitText } from '#lib/upgrade/git.ts'
import { ReviewError } from './owner.ts'
import {
  maxPatch,
  request,
  type InvolvementRequest,
  type ReviewBrief,
  type Assessment,
  type ReviewProject,
} from './protocol.ts'

export function skyProject(code: string): ReviewProject {
  return { name: 'Sky', folder: code, validate: checkSubmission, assess: (item) => assessSky(code, item) }
}

const source = /^(?:src|packages|bin|services|extensions|docs\/public)\/[a-zA-Z0-9_@+./-]+$/
const restricted = /(^|\/)(?:\.|node_modules(?:\/|$)|private(?:\/|$))|\.(?:key|pem|p12|pfx|jks|sqlite|db)$/i
const unsafe =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[baprs]-[\w-]{10,}|AKIA[A-Z0-9]{16})|(?:password|api[_-]?key|secret|access[_-]?token)\s*[:=]\s*["'][^"'\s]{10,}["']/i

function checkFiles(files: string[]) {
  if (
    !files.length ||
    files.length > 64 ||
    files.some((f) => !source.test(f) || restricted.test(f) || f.includes('//'))
  )
    throw new Error('Choose up to 64 individual Sky source files. Omit private, hidden and generated files.')
}

/** Discussion turns cross the VM boundary without an owner editing each message. */
export function checkReviewText(...parts: string[]) {
  if (
    parts.some(
      (value) =>
        unsafe.test(value) ||
        /(?:^|\s)(?:\/Users\/|\/home\/[^/]+\/(?:\.sky|Sky(?:-Data)?)\/|~\/(?:\.sky|Sky(?:-Data)?)\/)/i.test(value),
    )
  )
    throw new Error('Remove credentials and private paths before sharing review feedback.')
}

// The first submission is reviewed by the owner before sharing it with a coding tool.
export function checkSubmission(item: InvolvementRequest) {
  const patch = item.review.patch
  if (
    Buffer.byteLength(patch) > maxPatch ||
    /^GIT binary patch$|^Binary files /m.test(patch) ||
    /[\0\uFFFD\u202a-\u202e\u2066-\u2069]/u.test(patch)
  )
    throw new Error('Submit a text change of at most 256 KB without hidden direction markers.')
  if (Object.values(item.review).some((value) => unsafe.test(value)))
    throw new Error('A possible credential was found. Remove it from the proposal and retry.')
}

const env = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
}
async function git(dir: string, args: string[], index?: string) {
  const result = await runCommand(
    'git',
    ['-C', dir, '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      env: index ? { ...env, GIT_INDEX_FILE: index } : env,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    },
  )
  if (!result.success) throw new Error('Could not read the proposed files. Check their paths, size and Sky revision.')
  return result.stdout
}

/** Take only the requested paths, including new files. Leave the agent's real Git index alone. */
export async function skyProposal(dir: string, base: string, brief: ReviewBrief, files: string[]) {
  checkFiles(files)
  if ((await gitText(dir, 'rev-parse', 'HEAD')) !== base)
    throw new Error('The Sky worktree changed. Check the installed build and retry.')
  const scratch = await mkdtemp(join(tmpdir(), 'sky-proposal-'))
  try {
    const index = join(scratch, 'index')
    await git(dir, ['read-tree', base], index)
    await git(dir, ['--literal-pathspecs', 'add', '-A', '--', ...files], index)
    const changed = (await git(dir, ['diff', '--cached', '--name-only', '-z', base], index)).split('\0').filter(Boolean)
    if (!changed.length || changed.some((file) => !files.includes(file)))
      throw new Error(
        'List the individual changed files to propose, including new tests. Directories are not accepted.',
      )
    const patch = await git(
      dir,
      [
        'diff',
        '--cached',
        '--full-index',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        base,
        '--',
      ],
      index,
    )
    const item = request.parse({ project: 'sky', review: { ...brief, kind: 'code-review', base, patch } })
    checkSubmission(item)
    return item
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Only the proposing VM uses this disposable checkout. Never change the agent's
 * live repair or install a revision as a side effect of answering a reviewer. */
export async function withReviewCheckout<T>(
  code: string,
  item: InvolvementRequest,
  work: (dir: string, files: string[]) => Promise<T>,
) {
  const { files } = await assessSky(code, item)
  const scratch = await mkdtemp(join(tmpdir(), 'sky-discussion-'))
  const dir = join(scratch, 'source')
  try {
    const objects = await gitText(code, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
    if (/[\r\n]/.test(objects)) throw new Error('Check the configured Sky checkout.')
    await git(scratch, ['init', '--template=', 'source'])
    await writeFile(join(dir, '.git/objects/info/alternates'), objects + '\n')
    await git(dir, ['checkout', '--detach', item.review.base])
    const patch = join(scratch, 'proposal.patch')
    await writeFile(patch, item.review.patch, { mode: 0o600 })
    await git(dir, ['apply', '--whitespace=nowarn', patch])
    return await work(dir, files)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Reconstruct against a known commit, never against the owner's working files. The bare repository
 * reads shared objects, but its index and all objects produced by the review are disposable. */
export function assessSky(code: string, item: InvolvementRequest): Promise<Assessment> {
  return withAssessment(code, item, async (assessment) => assessment)
}

async function withAssessment<T>(
  code: string,
  item: InvolvementRequest,
  run: (assessment: Assessment, repo: string, path: string, removals: string[]) => Promise<T>,
) {
  checkSubmission(item)
  const { base, patch } = item.review
  const head = await gitText(code, 'rev-parse', 'HEAD')
  const objects = await gitText(code, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
  if (/[\r\n]/.test(objects)) throw new Error('Check the configured Sky checkout.')
  const scratch = await mkdtemp(join(tmpdir(), 'sky-review-'))
  const repo = join(scratch, 'base')
  try {
    await git(scratch, ['init', '--bare', '--template=', 'base'])
    await writeFile(join(repo, 'objects/info/alternates'), objects + '\n')
    await git(repo, ['merge-base', '--is-ancestor', base, head]).catch(() => {
      throw new Error(
        'The proposed Sky build is missing from this checkout’s history. Update Sky or ask for a new patch.',
      )
    })
    const result = await reviewPatch(scratch, base, patch)
    if (!result || result.diff !== patch)
      throw new Error('The patch does not match the reconstructed Sky change. Ask the agent to regenerate it.')
    const entries = (await git(repo, ['diff', '--raw', '--no-renames', '-z', base, result.tree])).split('\0')
    const files: string[] = []
    const removals: string[] = []
    for (let i = 0; i < entries.length - 1; i += 2) {
      if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(entries[i]))
        throw new Error('Only regular files can be reviewed. Ask the agent to omit links and submodules.')
      files.push(entries[i + 1])
      if (entries[i].endsWith(' D')) removals.push(entries[i + 1])
    }
    checkFiles(files)
    const path = join(scratch, 'check.patch')
    if (base === head) return await run({ head, files, check: 'current' }, repo, path, removals)
    await git(repo, ['read-tree', head])
    await writeFile(path, patch, { mode: 0o600 })
    const applies = (...flags: string[]) =>
      git(repo, ['apply', '--cached', '--check', ...flags, path]).then(
        () => true,
        () => false,
      )
    const check = (await applies('--reverse')) ? 'present' : (await applies()) ? 'applies' : 'conflict'
    return await run({ head, files, check }, repo, path, removals)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Inspect before asking, then repeat from fresh evidence after confirmation.
 * --index compares every affected worktree file against HEAD, including edits
 * outside the patch hunks. Its index and objects live in the disposable repo. */
export function reviewCheckout(
  code: string,
  item: InvolvementRequest,
  head: string,
  operation: 'inspect' | 'verify' | { signal: AbortSignal; trash: (file: string) => Promise<string> },
) {
  return withAssessment(code, item, async (assessment, repo, path, removals) => {
    const { files, check } = assessment
    if (head !== assessment.head || check === 'conflict' || check === 'present')
      throw new ReviewError(
        'The checkout changed. Read the proposal again and review the current commit before asking for approval.',
      )
    const root = await realpath(code)
    if (root !== (await gitText(code, 'rev-parse', '--show-toplevel')))
      throw new ReviewError('Reopen the review from the root of the Sky checkout.')
    await git(repo, ['read-tree', head])
    await writeFile(path, item.review.patch, { mode: 0o600 })
    const isolated = (...args: string[]) =>
      git(code, ['--git-dir=' + repo, '--work-tree=' + code, '--literal-pathspecs', ...args])
    if (operation === 'verify') {
      // Include untracked additions, which the owner's git diff omits.
      await git(repo, ['apply', '--cached', '--whitespace=nowarn', path])
      await isolated('diff', '--quiet', '--no-ext-diff', '--no-textconv', '--', ...files)
      for (const file of removals) {
        const absent = await lstat(join(root, file)).then(() => false, missing)
        if (!absent) throw new ReviewError('A removed file reappeared during verification.')
      }
      return files
    }
    const hazard = await checkoutHazard(code)
    if (hazard)
      throw new ReviewError('Resolve the active Git operation or hidden tracked files before applying this change.')
    const dirty = await git(code, [
      '--literal-pathspecs',
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
      '--ignored',
      '-z',
      '--',
      ...files,
    ])
    if (dirty) {
      const affected = files.find((file) => dirty.split('\0').some((line) => line.slice(3) === file || line === file))
      throw new ReviewError(
        'Local changes overlap ' +
          (affected ?? 'the reviewed files') +
          '. Preserve them and resolve the overlap before retrying.',
      )
    }
    const tracked = (await isolated('ls-files', '-z', '--', ...files)).split('\0').filter(Boolean)
    if (tracked.length) await isolated('add', '--refresh', '--', ...tracked)
    const apply = (...flags: string[]) => isolated('apply', '--index', '--whitespace=nowarn', ...flags, path)
    await apply('--check').catch(() => {
      throw new ReviewError(
        'The reviewed files no longer match the checkout. Inspect local changes and retry with a clean copy of those files.',
      )
    })
    if (operation !== 'inspect') {
      if (head !== (await gitText(code, 'rev-parse', 'HEAD')))
        throw new ReviewError('The commit changed during approval. Review it again.')
      operation.signal.throwIfAborted()
      // The complete patch passed --check above. Exclude removals from the
      // worktree write so that every original goes through the system Trash.
      const moved = new Map<string, string>()
      try {
        for (const file of removals) {
          const source = join(root, file)
          if ((await realpath(source)) !== source || !(await lstat(source)).isFile())
            throw new ReviewError('One of the files to move to Trash changed.')
          moved.set(source, await operation.trash(source))
        }
        if (removals.length < files.length) await apply(...removals.map((file) => '--exclude=' + file))
      } catch {
        const restored = await Promise.allSettled(
          [...moved].map(([source, backup]) => copyFile(backup, source, constants.COPYFILE_EXCL)),
        )
        if (restored.some((result) => result.status === 'rejected'))
          throw new ReviewError(
            'Couldn’t finish the change. Check the affected files and recover any missing originals from Trash.',
          )
        throw new ReviewError('Git could not apply the approved diff. Inspect the affected files before retrying.')
      }
    }
    return files.map(
      (file) => (removals.includes(file) ? 'Move to Trash · ' : tracked.includes(file) ? 'Edit · ' : 'Add · ') + file,
    )
  })
}
