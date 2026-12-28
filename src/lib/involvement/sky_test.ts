import { spyOn } from 'bun:test'
import { readFile, rename, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { localSky, proposeSky } from '#lib/agents/maintenance/localSky.ts'
import * as guests from '#lib/agents/managedGuest.ts'
import { advance, fixture, note, problem } from '#lib/upgrade/fixtures.ts'
import { gitText } from '#lib/upgrade/git.ts'
import { assert, test } from '#test'
import { guestRequests } from './guest.ts'
import { createInvolvement } from './owner.ts'
import { revisionOf } from './protocol.ts'
import { assessSky, reviewCheckout, skyProject, skyProposal } from './sky.ts'

const file = 'src/commands/all/service/start.ts'
const files = { [file]: 'const value = 1\n' }
const brief = {
  title: 'Restore startup',
  problem: 'Service stopped',
  change: 'Wait until ready',
  checks: 'Retry passed',
  risks: 'Slow networks',
}

test('Reviewed removals use Trash and verification includes new files', async () => {
  const first = 'src/a.ts'
  const second = 'src/b.ts'
  const next = 'src/moved.ts'
  await fixture(
    async ({ install: { code, home }, base }) => {
      const a = join(code, first)
      const b = join(code, second)
      const moved = join(code, next)
      const backup = join(home, 'copy.ts')
      await rename(a, moved)
      await rename(b, backup)
      const proposal = await skyProposal(code, base, brief, [first, second, next])
      await rename(moved, a)
      await rename(backup, b)
      const status = () => gitText(code, 'status', '--porcelain')
      const signal = AbortSignal.timeout(10000)
      const list = await reviewCheckout(code, proposal, base, 'inspect')
      const before = await status()
      const failed = await problem(
        reviewCheckout(code, proposal, base, {
          signal,
          trash: async (path) => {
            if (path === b) throw new Error('Trash unavailable')
            await rename(path, backup)
            return backup
          },
        }),
      )
      assert({
        given: 'a rename, a removal and an interrupted move to Trash',
        should: 'identify every operation and restore prior originals without adding the new file',
        actual: [list, before, !!failed, await status()],
        expected: [['Move to Trash · src/a.ts', 'Move to Trash · src/b.ts', 'Add · src/moved.ts'], '', true, ''],
      })
      const trash: string[] = []
      await reviewCheckout(code, proposal, base, {
        signal,
        trash: async (path) => {
          const saved = join(home, 'trashed-' + trash.length)
          await rename(path, saved)
          trash.push(await readFile(saved, 'utf8'))
          return saved
        },
      })
      await reviewCheckout(code, proposal, base, 'verify')
      await note(code, next, 'a concurrent edit\n')
      assert({
        given: 'an approved move followed by an edit to the new unstaged file',
        should: 'keep the originals recoverable, leave the index intact and reject stale verification',
        actual: [
          trash,
          await gitText(code, 'diff', '--cached', '--name-only'),
          !!(await problem(reviewCheckout(code, proposal, base, 'verify'))),
        ],
        expected: [['first\n', 'second\n'], '', true],
      })
    },
    { [first]: 'first\n', [second]: 'second\n' },
  )
})

test('An agent can submit selected worktree edits for private review, even while the parent has other changes', async () => {
  await fixture(
    async ({ install, base, origin }) => {
      const guest = spyOn(guests, 'managedGuest').mockReturnValue(true)
      try {
        const dir = await localSky(install, 'prepare')
        const requests = guestRequests(install.home)
        await note(dir, file, 'const value = 2\n')
        await note(dir, 'src/new_test.ts', 'export {}\n')
        await note(dir, 'src/other.ts', 'unrelated\n')
        await note(install.code, file, 'owner edit\n')
        const state = (path: string) => gitText(path, 'status', '--porcelain', '-uall')
        const before = await Promise.all([state(dir), state(install.code)])
        const input = { ...brief, files: [file, 'src/new_test.ts'] }
        const { version } = await proposeSky(install, install.home, input)
        const again = await proposeSky(install, install.home, input)
        await note(dir, file, 'later\n')
        const saved = (await requests.read(version))!
        const review = await assessSky(install.code, saved)
        const after = await Promise.all([state(dir), state(install.code)])
        assert({
          given: 'a new test, a tracked change, an unrelated edit and repeated submission',
          should: 'preserve both indexes, freeze the diff and notify only once',
          actual: [again.version, await requests.pending(), after, review, saved.review.patch.includes('later')],
          expected: [version, [version], before, { head: base, check: 'current', files: input.files }, false],
        })
        const target = await advance(
          origin,
          { [file]: 'const value = 2\n', 'src/new_test.ts': 'export {}\n' },
          'Included',
          base,
        )
        await gitText(install.code, 'fetch', 'origin', 'main')
        await gitText(install.code, 'update-ref', 'HEAD', target)
        const answer = { version, decision: { action: 'local' as const } }
        assert({
          given: 'a newer build already containing the patch and an owner response retried after a disconnect',
          should: 'recognize the change and never overwrite the original decision',
          actual: [
            (await assessSky(install.code, saved)).check,
            await requests.receive(answer),
            await requests.receive(answer),
            await requests.receive({ version, decision: { action: 'incorporated' } }),
            await requests.pending(),
          ],
          expected: ['present', true, true, false, []],
        })
      } finally {
        guest.mockRestore()
      }
    },
    files,
    { headless: true },
  )
})

test('A new Sky proposal checks every field before queuing it and only identifies the field on failure', async () => {
  await fixture(async ({ install, base }) => {
    const { code, home } = install
    const queue = guestRequests(home)
    const path = join('/Users', 'sample', 'draft.txt')
    await note(code, file, 'export {}\n')
    const item = await skyProposal(code, base, brief, [file])
    const project = skyProject(code)
    const cases = ['title', 'problem', 'change', 'checks', 'risks', 'patch'] as const
    const results: boolean[] = []
    for (const field of cases) {
      const invalid = { ...item, review: { ...item.review, [field]: 'See "' + path + '"' } }
      const rejected = await problem(queue.submit(invalid))
      const host = await problem(Promise.resolve().then(() => project.validate(invalid)))
      results.push(rejected.includes(field + ' field') && !rejected.includes(path) && rejected === host)
    }
    const secret = '-----BEGIN ' + 'PRIVATE KEY-----'
    const blocked = await problem(skyProposal(code, base, { ...brief, checks: secret }, [file]))
    await note(code, file, path + '\n')
    const patch = await problem(skyProposal(code, base, brief, [file]))
    assert({
      given: 'a quoted private path in each field, a possible credential and a path after a diff marker',
      should: 'reject before storage, give safe field-specific guidance and retain no pending request',
      actual: [
        results.every(Boolean),
        blocked.includes('checks field') && !blocked.includes(secret),
        patch.includes('patch field') && !patch.includes(path),
        await queue.pending(),
      ],
      expected: [true, true, true, []],
    })
  }, files)
})

test('Review accepts only bounded text from the named source files and a known base', async () => {
  await fixture(async ({ install, base }) => {
    const dir = install.code
    await note(dir, file, 'export {}\n')
    const item = await skyProposal(dir, base, brief, [file])
    await symlink('other.ts', join(dir, 'src/link.ts'))
    const link = await skyProposal(dir, base, brief, ['src/link.ts'])
    const bad = (path: string) => problem(skyProposal(dir, base, brief, [path]))
    assert({
      given: 'private paths, a directory, secret text, an unknown base, extra instructions and a symbolic link',
      should: 'reject each before passing anything to a reviewer',
      actual: (
        await Promise.all([
          bad('../secret'),
          bad('src/.env'),
          bad('src/private/hidden.ts'),
          bad('src/commands'),
          problem(
            assessSky(dir, {
              ...item,
              review: { ...item.review, patch: item.review.patch + '+-----BEGIN PRIVATE KEY-----' },
            }),
          ),
          problem(assessSky(dir, { ...item, review: { ...item.review, base: 'a'.repeat(40) } })),
          problem(assessSky(dir, { ...item, review: { ...item.review, patch: 'Header\n' + item.review.patch } })),
          problem(assessSky(dir, link)),
        ])
      ).map(Boolean),
      expected: Array(8).fill(true),
    })
  }, files)
})

test('A failed exchange leaves unrelated reviews and their decisions available across a service restart', async () => {
  await fixture(async ({ install, base }) => {
    const agent = { key: 'atlas', name: 'Atlas', port: 1234, registration: 'first' }
    await note(install.code, file, 'const value = 2\n')
    const item = await skyProposal(install.code, base, brief, [file])
    const version = revisionOf(item)
    let broken = true
    let delivered = false
    const open = () =>
      createInvolvement({
        local: () => install.home,
        projects: { sky: skyProject(install.code) },
        peer: () => ({
          pending: async () => (broken ? ['b'.repeat(64), version] : [version]),
          read: async () => item,
          answer: async (key, reply) => {
            if (broken) throw new Error('lost connection')
            delivered = key === version && reply.action === 'incorporated'
          },
        }),
      })
    const first = open()
    await first.sync(agent)
    const visible = await first.pending(agent)
    await first.act(agent, version, { action: 'decide', decision: { action: 'incorporated' } })
    await first.sync(agent)
    const resumed = open()
    broken = false
    await resumed.sync(agent)
    assert({
      given: 'an incorrect digest from one request and a lost connection while answering another',
      should: 'flag incomplete work and retry only the saved reply with no reopened request',
      actual: [
        first.incomplete(agent),
        visible.map((p) => p.version),
        delivered,
        resumed.incomplete(agent),
        await resumed.pending(agent),
      ],
      expected: [true, [version], true, false, []],
    })
  }, files)
})
