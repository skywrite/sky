import { readFile, readdir, symlink } from 'node:fs/promises'
import * as path from 'node:path'
import { readProjectActivity } from '#lib/notebook/enrich/projectActivity.ts'
import { outputFile } from '#shared/fs/mod.ts'
import { v2 } from '#shared/nbfs/layout/mod.ts'
import { assert, test } from '#test'
import { withDayNotebook } from '../../day/_testNotebook.ts'
import ProjectsRelPreview from './preview.ts'

test('projects:rel:preview compares mixed links on the activity clock and never changes the notebook', async () => {
  await withDayNotebook(async (notebook) => {
    const { DIR_BASE, DIR_TIME } = notebook.context.config
    const DIR_PROJECTS = path.join(DIR_BASE, 'projects')
    const config = { ...notebook.context.config, DIR_PROJECTS, NBFS_LAYOUT: v2.pattern }
    const context = notebook.context.fork({ config })
    const file = path.join('time', v2.dayDir('2031-03-04'), 'actions', 'meetings', '09-00_Review.md')
    const source =
      '---\nwhen: 2031-03-04 10:00 30m\nwho: Jane Doe\nrel:\n  - Jane Doe\n  - ref: projects/Atlas\n    reason: Pilot\n---\nReview'
    await outputFile(path.join(DIR_BASE, file), source)
    await outputFile(
      path.join(DIR_PROJECTS, 'completed', '2031', 'Atlas', '_project', 'overview.md'),
      '---\nname: Atlas\ncreated: 2031-03-01\n---\n',
    )
    await outputFile(
      path.join(DIR_TIME, v2.dayFile('2031-03-04')),
      '## Work Complete\n\n- 10:00 > projects/Atlas -> completed\n',
    )
    const before = (await readdir(DIR_BASE, { recursive: true })).sort()
    const run = (input?: string, at?: string) =>
      new ProjectsRelPreview().run({
        ...notebook,
        context,
        args: { file: input, at, gaps: false, offline: true },
      })
    const preview = await run(file)
    const earlier = await run(undefined, '2031-03-04 09:59')
    const override = await run(file, '2031-03-04 09:59')
    const now = await run()
    assert({
      given: 'a timed meeting at closure, a misleading filename, an archived overview, and a dated lookup',
      should: 'report the old link without rewriting it or allowing a timestamp override',
      actual: [
        preview.data?.at,
        preview.data?.ineligible,
        preview.data?.proposed,
        earlier.data?.eligible,
        override.ok,
        now.data?.eligible,
        await readFile(path.join(DIR_BASE, file), 'utf8'),
        (await readdir(DIR_BASE, { recursive: true })).sort(),
      ],
      expected: [
        '2031-03-04 10:00',
        [{ ref: 'projects/Atlas', reason: 'Pilot' }],
        undefined,
        ['projects/Atlas'],
        false,
        [],
        source,
        before,
      ],
    })
  })
})

test('historical sources use notebook dates and reject unsafe or malformed input', async () => {
  await withDayNotebook(async (notebook) => {
    const config = { ...notebook.context.config, NBFS_LAYOUT: v2.pattern }
    const dir = path.join(config.DIR_TIME, v2.dayDir('2031-03-04'), 'actions', 'messages')
    const read = async (name: string, when = '') => {
      const file = path.join(dir, name + '.md')
      await outputFile(file, '---\nmedium: Slack\nto: pilot\n' + when + '\n---\nBody')
      const activity = await readProjectActivity(config, file)
      return [activity.at.toString(), activity.medium, activity.conversation]
    }
    const invalid = await read('Invalid', 'when: 2031-02-30 08:30').then(
      () => false,
      () => true,
    )
    const outside = path.join(config.DIR_BASE, 'private.md')
    await outputFile(outside, 'Private')
    const nested = path.join(dir, 'other.md')
    await symlink(outside, nested)
    const blocked = await readProjectActivity(config, nested).then(
      () => false,
      () => true,
    )
    assert({
      given: 'legacy activity times, date-only records, invalid days and a symlink outside the time tree',
      should: 'use known clocks, keep unknown times uncertain and reject unsafe sources',
      actual: [await read('09-42_Update'), await read('Note'), await read('Late', 'time: 25:00'), invalid, blocked],
      expected: [
        ['2031-03-04 09:42', 'slack', 'pilot'],
        ['2031-03-04', 'slack', 'pilot'],
        ['2031-03-04 25:00', 'slack', 'pilot'],
        true,
        true,
      ],
    })
  })
})
