import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { enrichContextDoc, enrichContextPayload } from './contextMeta.ts'

test('enrichContextDoc resolves notebook titles, kinds, dates, subtitles, and userPinned flags', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'sky-ctx-meta-'))
  try {
    const peopleDir = path.join(base, 'people')
    const orgsDir = path.join(base, 'orgs')
    const projectsDir = path.join(base, 'projects')
    const timeDir = path.join(base, 'time')
    const goalsDir = path.join(base, 'goals')

    await mkdir(path.join(peopleDir, '2026', 'ja'), { recursive: true })
    await mkdir(orgsDir, { recursive: true })
    await mkdir(path.join(projectsDir, 'open', 'Atlas', '_project'), { recursive: true })
    await mkdir(path.join(timeDir, '2026', 'W51', '12-20', 'actions', 'messages'), { recursive: true })
    await mkdir(path.join(timeDir, '2026', 'W51', '12-19', 'actions', 'meetings'), { recursive: true })
    await mkdir(goalsDir, { recursive: true })

    await writeFile(
      path.join(peopleDir, '2026', 'ja', 'Jane-Doe.md'),
      '---\nname: Jane Doe\norg: Northwind Labs\n---\n\nEngineering lead.\n',
    )
    await writeFile(path.join(orgsDir, 'Northwind-Labs.md'), '---\nname: Northwind Labs\n---\n\nPartner org.\n')
    await writeFile(
      path.join(projectsDir, 'open', 'Atlas', '_project', 'overview.md'),
      '---\nname: Atlas Q4 Renewal\n---\n\nOverview.\n',
    )
    await writeFile(
      path.join(timeDir, '2026', 'W51', '12-20', 'actions', 'messages', '14-22_Northwind-terms.md'),
      '---\nsummary: Northwind Partnership Terms\nmedium: email\n---\n\nBody.\n',
    )
    await writeFile(
      path.join(timeDir, '2026', 'W51', '12-19', 'actions', 'meetings', '10-00_Board-Prep.md'),
      '---\ntitle: Board Prep Sync\n---\n\nNotes.\n',
    )
    await writeFile(path.join(goalsDir, '2026.md'), '---\ntitle: 2026 Goals\n---\n\nShip Atlas.\n')

    const store = await MarkdownStore.build({
      peopleDirs: [peopleDir],
      orgDirs: [orgsDir],
      projectsDir,
      timeDirs: [timeDir],
      goalsDir,
    })

    const payload = enrichContextPayload(
      {
        kept: [
          { path: 'projects/open/Atlas/_project/overview.md', tokens: 6400, pinned: true },
          { path: 'goals/2026.md', tokens: 1200, pinned: true },
          { path: 'people/2026/ja/Jane-Doe.md', tokens: 2100 },
          { path: 'orgs/Northwind-Labs.md', tokens: 1850 },
          { path: 'time/2026/W51/12-20/actions/messages/14-22_Northwind-terms.md', tokens: 8900 },
          { path: 'time/2026/W51/12-19/actions/meetings/10-00_Board-Prep.md', tokens: 11200 },
        ],
        cut: [],
        log: [],
      },
      {
        baseDir: base,
        markdownStore: store,
        userPinned: new Set(['projects/open/Atlas/_project/overview.md']),
      },
    )

    assert({
      given: 'context documents backed by MarkdownStore and a user pin set',
      should: 'resolve titles, kinds, dates, subtitles, and distinguish user pins from core auto-pins',
      actual: payload.kept.map((d) => ({
        title: d.title,
        kind: d.kind,
        subtitle: d.subtitle,
        userPinned: d.userPinned ?? false,
      })),
      expected: [
        { title: 'Atlas Q4 Renewal', kind: 'project', subtitle: 'Project', userPinned: true },
        { title: '2026 Goals', kind: 'note', subtitle: 'Goal', userPinned: false },
        { title: 'Jane Doe', kind: 'person', subtitle: 'Person · Northwind Labs', userPinned: false },
        { title: 'Northwind Labs', kind: 'org', subtitle: 'Organization', userPinned: false },
        { title: 'Northwind Partnership Terms', kind: 'message', subtitle: 'Email · Dec 20', userPinned: false },
        { title: 'Board Prep Sync', kind: 'meeting', subtitle: 'Meeting · Dec 19', userPinned: false },
      ],
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('enrichContextDoc falls back cleanly to humanized titles and path kinds without MarkdownStore', () => {
  const doc = enrichContextDoc(
    { path: 'time/2026/W51/12-17/actions/ai-chats/16-10_Pricing-tier-fallback-options.md', tokens: 4900 },
    { baseDir: '/tmp/unused', markdownStore: null },
  )
  const day = enrichContextDoc(
    { path: 'time/2026/W52/12-22/day.md', tokens: 2400 },
    { baseDir: '/tmp/unused', markdownStore: null },
  )
  const plan = enrichContextDoc(
    { path: 'time/2026/W52/plan.md', tokens: 1500, pinned: true },
    { baseDir: '/tmp/unused', markdownStore: null },
  )

  assert({
    given: 'paths resolved without a live MarkdownStore',
    should: 'humanize filenames and infer kinds and subtitles cleanly',
    actual: [
      [doc.title, doc.kind, doc.subtitle],
      [day.title, day.kind, day.subtitle],
      [plan.title, plan.kind, plan.subtitle],
    ],
    expected: [
      ['Pricing tier fallback options', 'chat', 'Chat · Dec 17'],
      ['Dec 22 Daily Note', 'day', 'Day · Dec 22'],
      ['W52 Weekly Plan', 'note', 'Weekly Plan'],
    ],
  })
})
