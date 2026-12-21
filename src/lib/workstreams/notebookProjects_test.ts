import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { writePlanningChanges } from '#lib/nbfs/planningChanges.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { syncNotebookProjects } from './notebookProjects.ts'
import { moveProject } from './projectLifecycle.ts'
import { WorkstreamStore } from './store.ts'

const NOW = '2025-03-15 12:00'

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-notebook-projects-'))
  const notebook = path.join(root, 'notebook')
  const projectsDir = path.join(notebook, 'projects')
  // The saved work lives outside the notebook, as it does in a real install.
  const store = new WorkstreamStore(
    path.join(root, 'state', 'content', 'workstreams'),
    path.join(root, 'state'),
    notebook,
    undefined,
    path.join(root, 'state', 'content'),
  )
  const overview = (status: string, name: string) => path.join(projectsDir, status, name, '_project', 'overview.md')
  const write = async (status: string, name: string, body: string, header = `name: ${path.basename(name)}`) => {
    await mkdir(path.dirname(overview(status, name)), { recursive: true })
    await writeFile(overview(status, name), `---\n${header}\n---\n\n${body}`)
  }
  return {
    root,
    notebook,
    projectsDir,
    store,
    overview,
    write,
    sync: () => syncNotebookProjects({ store, projectsDir, now: () => NOW }),
    clean: () => rm(root, { recursive: true, force: true }),
  }
}

const ATLAS = [
  '# Atlas',
  '',
  '## What is the project?',
  '',
  'Launch the Atlas pilot with one partner.',
  '',
  '## Why does this matter?',
  '',
  'It proves the product with a real customer.',
  '',
  '## What does "done" look like?',
  '',
  '- The partner has signed the pilot scope.',
  '- The pilot is live for their team.',
  '',
  "## What's the first concrete step?",
  '',
  'Send the outline to Jane Doe.',
  '',
].join('\n')

test('an interrupted status change restores the original project folder and overview before releasing the writer', async () => {
  const f = await fixture()
  try {
    await f.write('open', 'Atlas', ATLAS, 'name: Atlas\nstatus: open\n# Keep this comment.')
    await f.sync()
    const current = (await f.store.list())[0]!
    const file = f.overview('open', 'Atlas')
    const before = await readFile(file, 'utf8')
    const notebook = {
      projectsDir: f.projectsDir,
      timeDir: path.join(f.notebook, 'time'),
      when: () => new PlainDateTime(NOW),
    }
    let destination: string | undefined
    const failure = await moveProject(
      f.store,
      notebook,
      current,
      { ...current, state: 'completed' },
      'Finished',
      async (work, changes) => {
        destination = work.projectFolder
        const record = path.join(f.store.contentRoot, current.path)
        await writePlanningChanges(
          [...changes, { file: record, before: await readFile(record, 'utf8'), after: 'new record' }],
          async (target, text) => {
            if (target === record) throw new Error('Interrupted record write')
            await mkdir(path.dirname(target), { recursive: true })
            await writeFile(target, text)
          },
        )
        throw new Error('Expected the record write to fail')
      },
    ).catch((error: Error) => error.message)
    await f.sync()
    assert({
      given: 'a record write failure after updating both the moved overview and the day file',
      should: 'return the original bytes and leave no day entry or archived copy',
      actual: [
        destination,
        failure,
        await readFile(file, 'utf8'),
        (await f.store.get(current.id))?.revision,
        await tree(f.notebook),
      ],
      expected: [
        'projects/completed/2025/Atlas',
        'Interrupted record write',
        before,
        current.revision,
        ['projects/open/Atlas/_project/overview.md'],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('a new closure follows the selected folder even when a previous year holds the same name', async () => {
  const f = await fixture()
  try {
    await f.write('completed/2024', 'Atlas', 'Older unrelated notes.')
    await f.write('open', 'Atlas', ATLAS)
    await f.sync()
    const item = (await f.store.list())[0]!
    const result = await f.store.changeStatus(
      item.id,
      item.revision,
      { state: 'completed', at: NOW },
      {
        projectsDir: f.projectsDir,
        timeDir: path.join(f.notebook, 'time'),
        when: () => new PlainDateTime(NOW),
      },
    )
    await f.sync()
    const current = (await f.store.get(item.id))!
    assert({
      given: 'an archived namesake from last year',
      should: 'retain the new archive and the correct outcome on refresh',
      actual: [current.projectFolder, current.revision, current.outcome],
      expected: ['projects/completed/2025/Atlas', result.workstream.revision, item.outcome],
    })
  } finally {
    await f.clean()
  }
})

async function tree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort()
}

test('an open project folder in the notebook becomes work on the page, once, without touching the notebook', async () => {
  const f = await fixture()
  try {
    await f.write('open', 'Atlas', ATLAS)
    const before = await readFile(f.overview('open', 'Atlas'), 'utf8')
    const problems = await f.sync()
    await f.sync()
    const items = await f.store.list()
    const [work] = items
    assert({
      given: 'one open project folder and two passes',
      should: 'add it once, named and defined by its overview, with the overview as a source Sky can read',
      actual: {
        problems,
        count: items.length,
        id: work?.id,
        project: work?.project,
        folder: work?.projectFolder,
        title: work?.title,
        intent: work?.intent,
        outcome: work?.outcome,
        state: work?.state,
        sky: work?.sky.mode,
        sources: work?.sources.map((source) => source.path),
      },
      expected: {
        problems: [],
        count: 1,
        id: 'Atlas',
        project: 'Atlas',
        folder: 'projects/open/Atlas',
        title: 'Atlas',
        intent: 'Launch the Atlas pilot with one partner.',
        outcome: '- The partner has signed the pilot scope.\n- The pilot is live for their team.',
        state: 'active',
        sky: 'off',
        sources: ['projects/open/Atlas/_project/overview.md'],
      },
    })
    assert({
      given: 'the same two passes',
      should: 'leave the notebook exactly as it was',
      actual: {
        files: await tree(f.notebook),
        overview: await readFile(f.overview('open', 'Atlas'), 'utf8'),
      },
      expected: { files: ['projects/open/Atlas/_project/overview.md'], overview: before },
    })
  } finally {
    await f.clean()
  }
})

test('the work follows its folder: an edited overview and a move between status folders', async () => {
  const f = await fixture()
  try {
    await f.write('open', 'Atlas', ATLAS)
    await f.sync()
    const added = (await f.store.get('Atlas'))!
    // Work the person adds on the page is theirs; a later pass must keep it.
    await f.store.put({ ...added, understanding: 'The partner wants a smaller scope.' }, added.revision)

    await f.write(
      'open',
      'Atlas',
      ATLAS.replace('- The pilot is live for their team.', '- The pilot runs for a month.'),
    )
    await f.sync()
    const edited = (await f.store.get('Atlas'))!

    await mkdir(path.join(f.projectsDir, 'hold'), { recursive: true })
    await rename(path.join(f.projectsDir, 'open', 'Atlas'), path.join(f.projectsDir, 'hold', 'Atlas'))
    await f.sync()
    const held = (await f.store.get('Atlas'))!

    await mkdir(path.join(f.projectsDir, 'completed', '2025'), { recursive: true })
    await rename(path.join(f.projectsDir, 'hold', 'Atlas'), path.join(f.projectsDir, 'completed', '2025', 'Atlas'))
    await f.sync()
    const closed = (await f.store.get('Atlas'))!

    assert({
      given: 'an overview edited by hand, then its folder moved to hold and to a completed year',
      should:
        'copy the new outcome, pause, then complete, follow the folder, and keep what the person added on the page',
      actual: {
        outcome: edited.outcome,
        states: [edited.state, held.state, closed.state],
        understanding: closed.understanding,
        folders: [edited, held, closed].map((work) => work.projectFolder),
        history: closed.history.map((entry) => entry.summary),
        count: (await f.store.list()).length,
      },
      expected: {
        outcome: '- The partner has signed the pilot scope.\n- The pilot runs for a month.',
        states: ['active', 'paused', 'completed'],
        understanding: 'The partner wants a smaller scope.',
        folders: ['projects/open/Atlas', 'projects/hold/Atlas', 'projects/completed/2025/Atlas'],
        history: [
          'Added from its project folder in your notebook.',
          'Its overview changed in your notebook.',
          'Its folder moved to hold in your notebook.',
          'Its folder moved to completed in your notebook.',
        ],
        count: 1,
      },
    })
  } finally {
    await f.clean()
  }
})

test('only open projects are added; parked, closed and unrelated work is left alone', async () => {
  const f = await fixture()
  try {
    await f.write('hold', 'Widget-V2', ATLAS)
    await f.write('whiteboard', 'Team-Survey', ATLAS)
    await f.write('completed/2024', 'Board-Update', ATLAS)
    const plain = await f.store.create({ title: 'Agree the Atlas pilot', outcome: 'A signed scope.' }, NOW)
    await f.sync()
    const items = await f.store.list()
    assert({
      given: 'projects on hold, on the whiteboard and completed, beside work that has no folder',
      should: 'add none of them and leave the existing work unchanged',
      actual: { ids: items.map((item) => item.id), revision: items[0]?.revision },
      expected: { ids: [plain.id], revision: plain.revision },
    })
  } finally {
    await f.clean()
  }
})

test('a folder is the project: its name wins, and an overview is optional', async () => {
  const f = await fixture()
  try {
    // An older overview: a different heading for done, and a name in its header that the folder no longer has.
    await f.write(
      'open',
      'Team Survey 2.0',
      '# Team survey\n\n## Why is this important?\n\nWe need the answers.\n\n## What is the definition of "done" so that you can close the project successfully?\n\nEvery team has answered.\n',
      'name: Old-Survey-Name',
    )
    await f.write('open', 'Widget-V2', '# Widget\n\nNotes only, no headings yet.\n')
    // A folder someone made by hand, with a file in it and no overview.
    await mkdir(path.join(f.projectsDir, 'open', 'Board-Update'), { recursive: true })
    await writeFile(path.join(f.projectsDir, 'open', 'Board-Update', 'Brief.md'), '# Brief\n')
    await mkdir(path.join(f.projectsDir, 'open', '.hidden'), { recursive: true })
    await writeFile(path.join(f.projectsDir, 'open', 'README.md'), 'Not a project.\n')
    const problems = await f.sync()
    const items = (await f.store.list()).sort((a, b) => a.title.localeCompare(b.title))
    assert({
      given: 'folders with an older overview under another name, an overview with no sections, and no overview at all',
      should: 'add each visible folder under its folder name, with an outcome and overview only where one is written',
      actual: {
        problems,
        projects: items.map((item) => [
          item.title,
          item.project,
          item.outcome,
          item.projectFolder,
          item.sources.map((source) => source.path),
          item.id === item.project,
        ]),
      },
      expected: {
        problems: [],
        projects: [
          ['Board-Update', 'Board-Update', '', 'projects/open/Board-Update', [], true],
          [
            'Team Survey 2.0',
            'Team Survey 2.0',
            'Every team has answered.',
            'projects/open/Team Survey 2.0',
            ['projects/open/Team Survey 2.0/_project/overview.md'],
            false,
          ],
          [
            'Widget-V2',
            'Widget-V2',
            '',
            'projects/open/Widget-V2',
            ['projects/open/Widget-V2/_project/overview.md'],
            true,
          ],
        ],
      },
    })
  } finally {
    await f.clean()
  }
})

test('an overview that cannot be read is named, and every folder still appears', async () => {
  const f = await fixture()
  try {
    await f.write('open', 'Atlas', ATLAS)
    await f.write('open', 'Widget-V2', ATLAS, 'name: [unclosed')
    const problems = await f.sync()
    assert({
      given: 'one overview with broken frontmatter beside a good one',
      should: 'say which file is broken and still list both folders as projects',
      actual: { problems, ids: (await f.store.list()).map((item) => item.id).sort() },
      expected: {
        problems: [
          {
            path: 'projects/open/Widget-V2/_project/overview.md',
            message: 'This project’s overview has invalid YAML frontmatter.',
          },
        ],
        ids: ['Atlas', 'Widget-V2'],
      },
    })
  } finally {
    await f.clean()
  }
})
