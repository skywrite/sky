import { lstat, mkdir, readFile, readlink, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, test } from '#test'
import { fixture, note, problem } from './fixtures.ts'
import { gitText } from './git.ts'
import { dependencies, inspectBuild, type Dependency } from './switch.ts'

test('A copied checkout refreshes Git metadata without accepting edits', async () => {
  await fixture(async ({ install: { code }, base }) => {
    const inspect = () => inspectBuild(code, base, base)
    const clean = await inspect()
    const file = 'src/records.ts'
    await writeFile(join(code, file), 'changed')
    const edited = await problem(inspect())
    await gitText(code, 'add', '--', file)
    const staged = await problem(inspect())
    assert({
      given: 'a copied index, then a real edit before and after staging',
      should: 'only allow the unchanged tree and preserve the staged bytes',
      actual: [
        clean.tree,
        edited.includes('edited files'),
        staged.includes('index contains local edits'),
        await gitText(code, 'show', ':' + file),
      ],
      expected: [base, true, true, 'changed'],
    })
  })
})

async function identity(dir: string) {
  const info = await lstat(dir)
  return `${info.dev}:${info.ino}`
}

async function overlay(code: string, dir: string) {
  const live = join(code, 'node_modules')
  const saved = join(dir, 'original-0')
  const ready = join(dir, 'staged-0')
  await mkdir(saved)
  await note(ready, 'new', 'candidate')
  await note(live, 'pkg/tool', 'original')
  await note(live, 'pkg/other', 'other')
  await symlink('pkg/tool', join(live, 'tool'))
  const dep: Dependency = {
    name: 'node_modules',
    original: await identity(saved),
    overlaySource: await identity(live),
    staged: await identity(ready),
  }
  return { live, saved, ready, dep }
}

const failRename = (code: string) => async () => {
  throw Object.assign(new Error(code), { code })
}

test('Only a reserved overlay backup can handle a refused directory move', async () => {
  await fixture(async ({ install: { code, home } }) => {
    const { live, saved, dep } = await overlay(code, home)
    const publish = (error: string) => dependencies(code, home, [dep], true, false, failRename(error))
    const denied = await problem(publish('EACCES'))
    await publish('EXDEV')
    const installed = await readFile(join(live, 'new'), 'utf8')
    const archived = await identity(saved)
    // A release predating the overlay fix only knows the saved backup's identity.
    const legacy = { name: dep.name, original: dep.original, staged: dep.staged }
    await dependencies(code, home, [legacy], false)
    await dependencies(code, home, [dep], false)
    const refused = await problem(dependencies(code, home, [legacy], true, false, failRename('EXDEV')))
    assert({
      given: 'an image-backed directory, an ordinary permission error and a later rollback',
      should: 'preserve links, only fall back for the overlay and remain compatible with earlier snapshots',
      actual: [
        denied.includes('EACCES'),
        installed,
        archived,
        await readlink(join(live, 'tool')),
        await readFile(join(live, 'tool'), 'utf8'),
        refused.includes('EXDEV'),
      ],
      expected: [true, 'candidate', dep.original, 'pkg/tool', 'original', true],
    })
  })
})

test('Interrupted overlay backup merges only the two recorded directories', async () => {
  await fixture(async ({ install: { code, home } }) => {
    const { live, saved, dep } = await overlay(code, home)
    const restore = (verifyOnly = false) => dependencies(code, home, [dep], false, verifyOnly)
    await mkdir(join(saved, 'pkg'))
    await rename(join(live, 'pkg/tool'), join(saved, 'pkg/tool'))
    await rename(live, live + '-held')
    await mkdir(live)
    const changed = await problem(restore(true))
    await rename(live + '-held', live)
    await restore(true)
    await note(live, 'pkg/tool', 'external')
    const conflict = await problem(restore())
    await rename(join(live, 'pkg/tool'), join(home, 'external'))
    await restore()
    await restore()
    assert({
      given: 'a crash between two files, a replacement root and a conflicting edit',
      should: 'reject the replacement, keep the edit and restore the split tree exactly once',
      actual: [
        changed.includes('replaced'),
        conflict.includes('conflicting'),
        await readFile(join(home, 'external'), 'utf8'),
        await readFile(join(live, 'tool'), 'utf8'),
        await readFile(join(live, 'pkg/other'), 'utf8'),
      ],
      expected: [true, true, 'external', 'original', 'other'],
    })
  })
})
