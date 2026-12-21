import { rm } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir, outputFile } from '#shared/fs/mod.ts'
import { ALL_LAYOUTS, v2 } from '#shared/nbfs/layout/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { ProjectHistory } from './projectHistory.ts'

async function fixture(layout = v2) {
  const root = await makeTempDir({ prefix: 'sky-project-history-' })
  const config = {
    DIR_TIME: path.join(root, 'calendar'),
    DIR_PROJECTS: path.join(root, 'projects'),
    NBFS_LAYOUT: layout.pattern,
  }
  return {
    project: (folder: string, header: string, scope = '') =>
      outputFile(
        path.join(config.DIR_PROJECTS, folder, '_project', 'overview.md'),
        '---\nname: ' + path.basename(folder) + '\n' + header + '\n---\n\n' + scope,
      ),
    day: (date: string, lines: string[]) =>
      outputFile(
        path.join(config.DIR_TIME, layout.dayFile(date)),
        ['## Work Complete', '', ...lines.map((line) => '- ' + line), ''].join('\n'),
      ),
    history: () => ProjectHistory.load(config),
    close: () => rm(root, { recursive: true, force: true }),
  }
}

for (const layout of ALL_LAYOUTS) {
  test('projects follow the recorded windows even in an archive · ' + layout.pattern, async () => {
    const f = await fixture(layout)
    try {
      await f.project('completed/2031/Atlas', 'created: 2031-03-06\nupdated: 2031-04-20')
      await f.day('2031-03-09', ['14:30 > projects/Atlas -> completed | Launched'])
      await f.day('2031-03-05', [
        '16:00 > projects/Atlas -> canceled | Deferred',
        '09:30 > projects/Atlas -> Created | Pilot',
        '12:00 > projects/Atlas -> Created a draft',
        '13:00 > projects/Atlas -> Completed review',
      ])
      await f.day('2031-03-07', ['24:15 > projects/atlas -> Reopened'])
      const history = await f.history()
      const open = (at: string) => history.openProjectsAt(new PlainDateTime(at)).map((p) => p.ref)
      const yes = ['projects/Atlas']
      assert({
        given: 'out-of-order events, a stale overview, ordinary work, a cancellation and a late-night reopening',
        should: 'include openings, exclude the instant of closure and leave the gap closed',
        actual: [
          '2031-03-05 09:29',
          '2031-03-05 09:30',
          '2031-03-05 15:59',
          '2031-03-05 16:00',
          '2031-03-06 12:00',
          '2031-03-08 00:14',
          '2031-03-07 24:15',
          '2031-03-09 14:29',
          '2031-03-09 14:30',
          '2031-04-19 11:00',
        ].map(open),
        expected: [[], yes, yes, [], [], [], yes, yes, [], []],
      })
      assert({
        given: 'an activity with no clock time on the day of a change',
        should: 'abstain and surface the creation date discrepancy separately',
        actual: [
          history.openProjectsAt(new PlainDate('2031-03-09')),
          history.issues.some((i) => i.message.includes('disagree')),
        ],
        expected: [[], true],
      })
    } finally {
      await f.close()
    }
  })
}

test('unknown intervals and conflicting project identities are reported, never silently opened', async () => {
  const f = await fixture()
  try {
    const created = 'created: 2031-03-01'
    await f.project('open/Atlas', created, '## Why is this important?\nRun a pilot.\n## What is done?\nPilot approved.')
    await f.project('open/Orion', 'updated: 2031-03-01')
    await f.project('canceled/2031/Tango', created + '\nupdated: 2031-05-01')
    await f.project('open/Maple', created)
    await f.project('completed/2031/maple', created)
    await f.project('open/Quartz', created + '\nstatus: completed')
    await f.project('open/Birch', created)
    await f.project('hold/Amber', created)
    await f.project('whiteboard/Jade', created)
    await f.project('open/Elm', 'created: 2031-02-30')
    await f.project('open/Spruce', created)
    await f.day('2031-03-03', [
      '08:00 > projects/Birch -> Closed',
      '16:00 > projects/Amber -> Paused',
      '16:75 > projects/Spruce -> Closed',
    ])
    const history = await f.history()
    const at = (day: string) =>
      history
        .openProjectsAt(new PlainDate(day))
        .map((p) => p.ref)
        .sort()
    assert({
      given: 'an unknown creation time, no reopening record, duplicate names and incomplete histories',
      should: 'retain the proven intervals and omit unsupported tails even when updated later',
      actual: [at('2031-03-01'), at('2031-03-02'), at('2031-03-04')],
      expected: [[], ['projects/Amber', 'projects/Atlas', 'projects/Birch'], ['projects/Atlas']],
    })
    assert({
      given: 'a legacy overview and records with missing or contradictory lifecycle information',
      should: 'extract purpose and success and identify the affected projects',
      actual: [
        history.openProjectsAt(new PlainDate('2031-03-04')),
        ['Orion', 'Tango', 'maple', 'Quartz', 'Birch', 'Elm', 'Spruce'].every((name) =>
          history.issues.some((i) => i.ref === 'projects/' + name && !i.message.startsWith('Incomplete')),
        ),
      ],
      expected: [
        [{ ref: 'projects/Atlas', intent: 'Run a pilot.', outcome: 'Pilot approved.', since: '2031-03-02 00:00' }],
        true,
      ],
    })
  } finally {
    await f.close()
  }
})
