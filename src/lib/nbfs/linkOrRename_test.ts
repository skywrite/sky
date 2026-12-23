import { lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { linkOrRename } from './linkOrRename.ts'

const names = (file: string) =>
  lstat(file).then(
    (info) => info.nlink,
    () => 0,
  )
const codeOf = (run: Promise<unknown>) =>
  run.then(
    () => 'moved',
    (error: NodeJS.ErrnoException) => error.code,
  )

for (const [where, inAgent, how, oldName, newName] of [
  ['on the Mac', false, 'linked', 2, 2],
  ['in an agent', true, 'renamed', 0, 1],
] as const) {
  test(`linkOrRename never replaces a file ${where}`, async () => {
    const dir = await makeTempDir({ prefix: 'link-or-rename-test-' })
    try {
      const file = (name: string) => path.join(dir, name)
      await writeFile(file('draft.md'), '# Atlas\n')
      assert({
        given: 'a finished file and a free name',
        should: inAgent ? 'rename it, so it never has two names' : 'add the name and leave the old one to the caller',
        actual: [
          await linkOrRename(file('draft.md'), file('Atlas.md'), inAgent),
          await names(file('draft.md')),
          await names(file('Atlas.md')),
          await readFile(file('Atlas.md'), 'utf8'),
        ],
        expected: [how, oldName, newName, '# Atlas\n'],
      })

      await writeFile(file('other.md'), '# Other\n')
      await mkdir(file('folder'))
      await symlink(file('gone.md'), file('broken.md'))
      assert({
        given: 'names held by a file, a folder and a broken symlink',
        should: 'refuse all three and leave both files alone',
        actual: [
          await codeOf(linkOrRename(file('other.md'), file('Atlas.md'), inAgent)),
          await codeOf(linkOrRename(file('other.md'), file('folder'), inAgent)),
          await codeOf(linkOrRename(file('other.md'), file('broken.md'), inAgent)),
          await readFile(file('other.md'), 'utf8'),
          await readFile(file('Atlas.md'), 'utf8'),
        ],
        expected: ['EEXIST', 'EEXIST', 'EEXIST', '# Other\n', '# Atlas\n'],
      })

      const drafts = Array.from({ length: 8 }, (_, index) => file(`draft-${index}.md`))
      await Promise.all(drafts.map((draft) => writeFile(draft, draft)))
      const results = await Promise.all(drafts.map((draft) => codeOf(linkOrRename(draft, file('one.md'), inAgent))))
      const winner = drafts[results.indexOf('moved')]
      assert({
        given: 'eight files that want the same name at once',
        should: 'let one have it and keep the other seven',
        actual: [
          results.filter((result) => result === 'moved').length,
          results.filter((result) => result === 'EEXIST').length,
          (await readFile(file('one.md'), 'utf8')) === winner,
          (await Promise.all(drafts.filter((draft) => draft !== winner).map(names))).every((count) => count === 1),
        ],
        expected: [1, 7, true, true],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
