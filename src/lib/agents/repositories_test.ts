import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeJson } from '#lib/jobs/files.ts'
import { runExecutable } from '#lib/sys/executable.ts'
import { assert, test } from '#test'
import { repositories, repositoryAction, type RepositoryAction } from './repositories.ts'

test('A repository copy has no remote and only the approved tree can reach a new branch', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-repo-copy-'))
  const home = join(local, 'guest')
  const remote = join(local, 'upstream')
  const archive = join(local, 'guest.tar')
  const env = { HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  async function run(program: string, args: string[]) {
    const result = await runExecutable(program, args, { env })
    if (!result.success) throw new Error(result.stderr)
    return result.stdout
  }
  const git = (...args: string[]) => run('git', ['-C', remote, ...args]).then((s) => s.trim())
  const command = async (args: string[]) => {
    if (args[0] === 'cp') await copyFile(args.at(-2)!, archive)
    else if (args.includes('/bin/bash'))
      return run(
        '/bin/bash',
        args.slice(args.indexOf('/bin/bash') + 1).map((arg) => (arg.endsWith('.tar') ? archive : arg)),
      )
    else if (!args.includes('/bin/rm')) throw new Error('Unexpected guest operation')
    return ''
  }
  const registration = 'synthetic'
  const requested: string[][] = []
  const act = (action: RepositoryAction) =>
    repositories(local, registration, command, action, {
      remote: () => pathToFileURL(remote).href,
      draft: async (repo, branch, title) => {
        requested.push([repo.name, repo.branch, branch, title])
        return 17
      },
    })
  try {
    await mkdir(home)
    await mkdir(remote)
    await git('init', '--bare', '--initial-branch=main', '--template=')
    const tree = await git('write-tree')
    const head = await git(
      '-c',
      'user.name=Example',
      '-c',
      'user.email=test@example.com',
      'commit-tree',
      tree,
      '-m',
      'Empty fixture',
    )
    await git('update-ref', 'refs/heads/main', head)
    const name = 'example/atlas'
    const { entries } = await act({ action: 'connect', registration, name })
    const { id } = entries[0]!
    const dir = join(home, 'code', id)
    const remotes = await run('git', ['-C', dir, 'remote'])
    await writeFile(join(dir, 'README.md'), 'Example project\n')
    const { review } = await act({ action: 'review', registration, id })
    const before = await git('branch', '--format=%(refname:short)')
    const action = {
      action: 'publish' as const,
      title: 'Add an introduction',
      review: review!.digest,
      registration,
      id,
    }
    const result = await act(action)
    const duplicate = await act(action).catch((e: Error) => e.message)
    assert({
      given: 'a single-revision repository and a new guest file',
      should: 'publish only after review, leave main untouched and refuse a duplicate approval',
      actual: [
        remotes,
        before,
        review!.diff.includes('+Example project'),
        await git('rev-parse', 'main'),
        await git('show', review!.branch + ':README.md'),
        requested,
        result.entries[0]!.sent[review!.digest].number,
        String(duplicate).includes('already requested'),
      ],
      expected: ['', 'main', true, head, 'Example project', [[name, 'main', review!.branch, action.title]], 17, true],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})

test('A repository preview is bound to the agent, base tree and exact changes', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-repos-'))
  try {
    const id = '2025-03-15_123456_Example-Atlas'
    const registration = 'sample'
    const root = join(local, 'repositories')
    const bare = join(root, id, 'base')
    await mkdir(bare, { recursive: true })
    await runExecutable('git', ['init', '--bare', bare])
    const base = (await runExecutable('git', ['-C', bare, 'write-tree'])).stdout.trim()
    await writeJson(join(root, 'connections.json'), [{ name: 'example/atlas', id, base, branch: 'main', sent: {} }])
    const diff = (text: string) => `diff --git a/hello.txt b/hello.txt
new file mode 100644
--- /dev/null
+++ b/hello.txt
@@ -0,0 +1 @@
+${text}
`
    const read = () => diff('Hello')
    const report = await repositories(local, registration, async () => read(), { action: 'review', id, registration })
    const publish = {
      action: 'publish' as const,
      id,
      registration,
      title: 'Add a greeting',
      review: report.review!.digest,
    }
    const stale = await repositories(local, registration, async () => diff('Other change'), publish).catch(
      (e: Error) => e.message,
    )
    const changed = await repositories(local, 'replacement', async () => read(), publish).catch((e: Error) => e.message)
    const denied = ['../atlas', 'host/test.git', 'https://example.com/test', '--upload-pack/foo', 'example/..']
    const disconnected = await repositories(local, registration, undefined, { action: 'disconnect', id, registration })
    assert({
      given: 'a local diff, a changed guest file, and a stale registration',
      should: 'render the host diff and reject both approvals before any GitHub calls',
      actual: [
        report.review?.diff.includes('+Hello'),
        String(stale).includes('changed after review'),
        String(changed).includes('agent has changed'),
        denied.some((name) => repositoryAction.safeParse({ action: 'connect', registration, name }).success),
        disconnected.entries,
      ],
      expected: [true, true, true, false, []],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
