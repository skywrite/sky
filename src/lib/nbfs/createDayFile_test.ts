import { readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { createDayFile } from './createDayFile.ts'

for (const [where, sharedFolder] of [
  ['on the Mac', false],
  ["in an agent's shared folder", true],
] as const) {
  test(`createDayFile never replaces a file ${where}`, async () => {
    const dir = await makeTempDir({ prefix: 'create-day-file-test-' })
    try {
      const file = path.join(dir, '12-31', 'day.md')
      const drafts = Array.from({ length: 8 }, (_, index) => `# Draft ${index}\n`)
      const created = await Promise.all(drafts.map((draft) => createDayFile(file, draft, sharedFolder)))
      assert({
        given: 'eight requests for the same missing file',
        should: 'publish the one that reports success and leave nothing else behind',
        actual: {
          created: created.filter(Boolean).length,
          content: await readFile(file, 'utf8'),
          files: await readdir(path.dirname(file)),
        },
        expected: { created: 1, content: drafts[created.indexOf(true)], files: ['day.md'] },
      })

      await writeFile(file, '# Edited by hand\n')
      const dangling = path.join(dir, 'dangling.md')
      await symlink(path.join(dir, 'gone.md'), dangling)
      assert({
        given: 'a name held by an edited file or by a broken symlink',
        should: 'refuse both and keep the edit',
        actual: [
          await createDayFile(file, '# New\n', sharedFolder),
          await createDayFile(dangling, '# New\n', sharedFolder),
          await readFile(file, 'utf8'),
        ],
        expected: [false, false, '# Edited by hand\n'],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
