import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { ProjectHistory } from '#lib/notebook/enrich/projectHistory.ts'
import type { CaptureRequest, CaptureResponse } from '#lib/workstreams/captureTypes.ts'
import { CARD_HEIGHT, CARD_WIDTH, defaultWorkstreamPosition } from '#lib/workstreams/layout.ts'
import { syncNotebookProjects } from '#lib/workstreams/notebookProjects.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import {
  ActivitySchema,
  SkySchema,
  type WorkstreamDeletionReceipt,
  type WorkstreamRecord,
  type WorkstreamReport,
} from '#lib/workstreams/types.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import ProjectDocument from '#shared/models/Project/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { startDraft } from '../../../web/client/workstreams/captureWizard.ts'
import type { DraftSummary, SavedDraft } from './drafts.ts'
import { createWorkstreamRoutes, type WorkstreamsRoutesOptions } from './mod.ts'

const NOW = '2025-03-15 12:00'
type Created = WorkstreamRecord & { position: WorkstreamReport['layout'][string] }

interface FixtureOptions {
  capture?: WorkstreamsRoutesOptions['capture']
  syncProjects?: (store: WorkstreamStore, projectsDir: string) => Promise<never>
  withProjectsDir?: boolean
}

async function fixture(options: FixtureOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-route-'))
  const notebook = options.withProjectsDir ? path.join(root, 'notebook') : root
  const projectsDir = path.join(notebook, 'projects')
  const store = options.withProjectsDir
    ? new WorkstreamStore(
        path.join(root, 'state', 'content', 'workstreams'),
        path.join(root, 'state'),
        notebook,
        undefined,
        path.join(root, 'state', 'content'),
      )
    : new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root)

  let when = new PlainDateTime(NOW)
  const makeApp = () =>
    createWorkstreamRoutes({
      store,
      trashDir: path.join(root, '.trash'),
      now: () => NOW,
      today: () => NOW.slice(0, 10),
      capture: options.capture,
      automation: async () => null,
      setup: async () => ({}),
      draft: async () => ({ title: 'Atlas pilot' }),
      run: async (id) => ({
        id: 'run',
        workstreamId: id,
        status: 'nothing',
        trigger: 'manual',
        started: NOW,
        summary: '',
        artifactIds: [],
      }),
      planDay: async (id) => (await store.get(id))!,
      ...(options.withProjectsDir
        ? {
            projectNotebook: { projectsDir, timeDir: path.join(notebook, 'time'), when: () => when },
            syncProjects: (place) =>
              options.syncProjects
                ? options.syncProjects(store, projectsDir)
                : syncNotebookProjects({ store, projectsDir, now: () => NOW, place }),
          }
        : {}),
    })
  const app = makeApp()
  const send = (
    url: string,
    data: unknown,
    {
      method = 'POST',
      origin,
      signal,
      json = true,
    }: { method?: string; origin?: string; signal?: AbortSignal; json?: boolean } = {},
  ) =>
    app.request(url, {
      method,
      headers: {
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify(data),
      signal,
    })
  const create = async (body: unknown): Promise<Created> => {
    const response = await send('/create', body)
    if (response.status !== 201 && response.status !== 200) throw new Error(await response.text())
    return response.json()
  }
  const report = async () => (await (await makeApp().request('/status')).json()) as WorkstreamReport
  return {
    root,
    projectsDir,
    setTime: (time: string) => {
      when = new PlainDateTime(time)
    },
    store,
    app,
    send,
    create,
    report,
    clean: () => rm(root, { recursive: true, force: true }),
  }
}

test('an empty project link can be reloaded or discarded before the first autosave', async () => {
  const f = await fixture()
  try {
    const data = startDraft()
    const url = '/drafts/' + data.requestId
    const open = await (await f.app.request(url)).json()
    const list = await (await f.app.request('/drafts')).json()
    const removed = await f.send(url + '/discard', { revision: 0 })
    const late = await f.send('/drafts', { revision: 0, data: { ...data, intent: 'Pilot the guide' } })
    assert({
      given: 'an address opened before typing, then discarded while the first write is delayed',
      should: 'list no blank draft and retire the address without recreating the draft',
      actual: [open, list, removed.status, late.status, (await f.app.request(url)).status],
      expected: [{ empty: true }, [], 200, 409, 404],
    })
  } finally {
    await f.clean()
  }
})

test('discard trashes just the reviewed draft and keeps delayed saves and starts from recreating it', async () => {
  const f = await fixture()
  try {
    const data = startDraft('Invite pilot readers')
    const id = data.requestId
    const other = startDraft('Plan a move')
    const url = '/drafts/' + id
    const discard = (revision: number) => f.send(url + '/discard', { revision })
    const list = async () => (await (await f.app.request('/drafts')).json()) as DraftSummary[]
    const source = path.join(f.root, 'Guide.md')
    await writeFile(source, 'Pilot guide')
    data.documents.include.push('Guide.md')
    await f.send('/drafts', { revision: 0, data })
    await f.send('/drafts', { revision: 0, data: other })
    const first = (await list()).find((d) => d.id === id)!
    data.title = 'Atlas pilot'
    await f.send('/drafts', { revision: first.revision, data })
    const foreign = await f.send(url + '/discard', { revision: 2 }, { origin: 'https://example.com' })
    const stale = await discard(first.revision)
    const current = (await (await f.app.request(url)).json()) as SavedDraft
    assert({
      given: 'a draft edited in a different tab since the list loaded',
      should: 'reject cross-site and stale discards and keep the newer edits',
      actual: [first.revision, foreign.status, stale.status, current.data.title, current.revision],
      expected: [1, 403, 409, 'Atlas pilot', 2],
    })
    const removed = await discard(current.revision)
    const retry = await discard(current.revision)
    const lateSave = await f.send('/drafts', { revision: current.revision, data })
    const lateFirstSave = await f.send('/drafts', { revision: 0, data })
    const lateStart = await f.send('/create', { title: data.title, requestId: id })
    const trashed = JSON.parse(await readFile(path.join(f.root, '.trash', id + '.json'), 'utf8')) as SavedDraft
    assert({
      given: 'a confirmed discard, a lost reply and late requests from an old tab',
      should: 'keep the saved draft in Trash, leave the document and other draft alone and create no project',
      actual: [
        removed.status,
        retry.status,
        lateSave.status,
        lateFirstSave.status,
        lateStart.status,
        (await f.app.request(url)).status,
        (await list()).map((d) => d.id),
        trashed,
        await readFile(source, 'utf8'),
        (await f.store.list()).length,
      ],
      expected: [200, 200, 409, 409, 409, 404, [other.requestId], current, 'Pilot guide', 0],
    })
  } finally {
    await f.clean()
  }
})

test('a draft survives an unavailable Trash and a completed project cannot be discarded as a draft', async () => {
  const f = await fixture()
  try {
    const data = startDraft('Plan a move')
    const url = '/drafts/' + data.requestId
    await f.send('/drafts', { revision: 0, data })
    await writeFile(path.join(f.root, '.trash'), 'Not a directory')
    const failed = await f.send(url + '/discard', { revision: 1 })
    const restored = await f.app.request(url)
    const updated = await f.send('/drafts', { revision: 1, data: { ...data, title: 'Move' } })
    const created = await f.create({ title: 'Move', requestId: data.requestId })
    const blocked = await f.send(url + '/discard', { revision: 2 })
    assert({
      given: 'a failed move to Trash followed by project creation',
      should: 'allow editing the draft after failure and protect the created project',
      actual: [failed.status, restored.status, updated.status, blocked.status, (await f.store.get(created.id))?.title],
      expected: [503, 200, 200, 409, 'Move'],
    })
  } finally {
    await f.clean()
  }
})

test('a web project has one editable notebook overview, one stable ref and a day timeline across retries', async () => {
  const f = await fixture({ withProjectsDir: true })
  try {
    const input = {
      title: 'Atlas Pilot',
      intent: 'Learn about the pilot.',
      outcome: 'Finish the launch.',
      understanding: 'A team is ready.',
      goals: [{ id: 'pilot', title: 'Invite a partner', done: false }],
      activities: [{ id: 'invite', title: 'Send an invitation', kind: 'action' }],
      requestId: 'first-capture',
    }
    const first = await f.create(input)
    const replayed = await f.create(input)
    const open = path.join(f.projectsDir, 'open', 'Atlas-Pilot', '_project', 'overview.md')
    const created = ProjectDocument.fromMarkdown(await readFile(open, 'utf8'))
    const afterRefresh = (await f.report()).items
    const change = await f.send(
      '/' + first.id,
      {
        revision: first.revision,
        patch: {
          title: 'Atlas Beta',
          outcome: 'Two launches.',
          goals: [{ ...input.goals[0], done: true }],
        },
      },
      { method: 'PUT' },
    )
    if (!change.ok) throw new Error(await change.text())
    const edited = (await change.json()) as WorkstreamRecord
    const text = await readFile(open, 'utf8')
    await writeFile(open, text + '\n## Owner notes\n\nKeep these notes.\n')
    f.setTime('2025-03-15 15:30')
    const close = (revision: string) =>
      f.send('/' + first.id + '/status', { revision, state: 'completed', note: 'Both pilots shipped.' })
    const stale = await close(edited.revision)
    const latest = (await f.report()).items[0]!
    const closed = await close(latest.revision)
    if (!closed.ok) throw new Error(await closed.text())
    const archived = ProjectDocument.fromMarkdown(
      await readFile(path.join(f.projectsDir, 'completed', '2025', 'Atlas-Pilot', '_project', 'overview.md'), 'utf8'),
    )
    const day = DayDocument.fromMarkdown(
      await readFile(path.join(f.store.notebookRoot, 'time', dayFile('2025-03-15')), 'utf8'),
    )
    const final = (await f.report()).items
    assert({
      given: 'a web project with goals, an ambiguous create retry, a rename and an external note before closure',
      should: 'keep the title, one ID, original slug, user content and a single day entry at each transition',
      actual: [
        first.project,
        replayed.id,
        afterRefresh.map((i) => [i.title, i.revision]),
        created.status,
        created.name,
        created.markdown.includes(input.intent),
        created.markdown.includes(input.activities[0].title),
        text.includes('[x] Invite a partner'),
        text.includes('Two launches.'),
        stale.status,
        final.map((i) => [i.id, i.title, i.outcome, i.state]),
        archived.status,
        archived.closedReason,
        archived.markdown.includes('Keep these notes.'),
        day.projectRefs.map((r) => [r.time, r.path, r.title]),
      ],
      expected: [
        'Atlas-Pilot',
        first.id,
        [[input.title, first.revision]],
        'open',
        'Atlas-Pilot',
        true,
        true,
        true,
        true,
        409,
        [[first.id, 'Atlas Beta', 'Two launches.', 'completed']],
        'completed',
        'Both pilots shipped.',
        true,
        [
          ['12:00', 'projects/Atlas-Pilot', 'Created | Atlas Pilot'],
          ['15:30', 'projects/Atlas-Pilot', 'completed | Both pilots shipped.'],
        ],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('new project slugs avoid archived and live names, including case variants and concurrent requests', async () => {
  const f = await fixture({ withProjectsDir: true })
  try {
    await mkdir(path.join(f.projectsDir, 'open', 'ORION'), { recursive: true })
    await mkdir(path.join(f.projectsDir, 'completed', '2024', 'Orion_2'), { recursive: true })
    const projects = await Promise.all(['one', 'two'].map((requestId) => f.create({ requestId, title: 'Orion' })))
    const refs = DayDocument.fromMarkdown(
      await readFile(path.join(f.store.notebookRoot, 'time', dayFile('2025-03-15')), 'utf8'),
    ).projectRefs
    assert({
      given: 'two projects with the same display title and two occupied names',
      should: 'allocate new folders and record both creations without overwriting anything',
      actual: [projects.map((p) => p.project).sort(), refs.map((r) => r.path).sort(), (await f.report()).items.length],
      expected: [['Orion-3', 'Orion-4'], ['projects/Orion-3', 'projects/Orion-4'], 3],
    })
  } finally {
    await f.clean()
  }
})

test('a broken day file never leaves an unlinked folder or a partly moved project', async () => {
  const f = await fixture({ withProjectsDir: true })
  try {
    const first = await f.create({ title: 'Atlas' })
    const day = path.join(f.store.notebookRoot, 'time', dayFile('2025-03-15'))
    const previous = await readFile(day, 'utf8')
    const broken = previous + '\n## Professional Complete\n\n- Check this list.\n'
    await writeFile(day, broken)
    const create = await f.send('/create', { title: 'Orion', requestId: 'second-capture' })
    const close = await f.send('/' + first.id + '/status', { revision: first.revision, state: 'canceled' })
    const records = (await f.report()).items
    assert({
      given: 'a day with ambiguous Complete headings',
      should: 'refuse both writes, leave the file alone and keep the project active',
      actual: [
        create.status,
        close.status,
        records.map((item) => [item.projectFolder, item.revision]),
        await readFile(day, 'utf8'),
      ],
      expected: [409, 409, [['projects/open/Atlas', first.revision]], broken],
    })
    await writeFile(day, previous)
    const retried = await f.create({ title: 'Orion', requestId: 'second-capture' })
    assert({
      given: 'a corrected day file',
      should: 'let the original request claim its folder',
      actual: retried.project,
      expected: 'Orion',
    })
  } finally {
    await f.clean()
  }
})

test('earlier web records are linked in place with the original notebook day, closure time and reason', async () => {
  const f = await fixture({ withProjectsDir: true })
  try {
    const timeDir = path.join(f.store.notebookRoot, 'time')
    const file = path.join(timeDir, dayFile('2025-03-13'))
    await mkdir(path.dirname(file), { recursive: true })
    const before =
      '---\ncreated: 2025-03-13\nstarted: "07:00"\ntz: UTC\n---\n\n# **2025-03-13**\n\n## Professional Complete\n\n- 15:30 > Earlier task\n  - Keep **all** of this.\n\n## Notes\n\nAn unrelated note.\n'
    await writeFile(file, before)
    const created = await f.store.create({ title: 'Atlas Pilot', outcome: 'Finish training.' }, '2025-03-13 16:01', {
      operationId: 'capture:old',
    })
    const { workstream: closed } = await f.store.changeStatus(created.id, created.revision, {
      state: 'canceled',
      note: 'Partner changed.',
      at: '2025-03-14 01:02',
    })
    const first = await f.create({ requestId: 'old', title: 'Ignored on retry' })
    const retry = await f.create({ requestId: 'old', title: 'Ignored again' })
    const doc = ProjectDocument.fromMarkdown(
      await readFile(path.join(f.store.notebookRoot, first.projectFolder!, '_project/overview.md'), 'utf8'),
    )
    const day = await readFile(file, 'utf8')
    const other = await f.store.create({ title: 'Orion Pilot' }, '2025-03-13 18:00')
    const result = await f.send('/' + other.id + '/status', {
      revision: other.revision,
      state: 'completed',
      note: 'Delivered.',
    })
    if (!result.ok) throw new Error(await result.text())
    const moved = (await f.store.get(other.id))!
    const restored = await f.report()
    assert({
      given: 'a canceled old capture retried twice and an older active project closed for the first time',
      should: 'keep IDs and history, write the actual events once and preserve unrelated text exactly',
      actual: [
        retry.id,
        first.revision === retry.revision,
        first.history,
        first.projectFolder,
        doc.status,
        doc.closedReason,
        doc.yaml.created,
        day,
        moved.projectFolder,
        restored.items.length,
      ],
      expected: [
        created.id,
        true,
        closed.history,
        'projects/canceled/2025/Atlas-Pilot',
        'canceled',
        'Partner changed.',
        '2025-03-13',
        before.replace(
          '\n\n## Notes',
          '\n- 16:01 > projects/Atlas-Pilot -> Created | Atlas Pilot\n- 25:02 > projects/Atlas-Pilot -> canceled | Partner changed.\n\n## Notes',
        ),
        'projects/completed/2025/Orion-Pilot',
        2,
      ],
    })
  } finally {
    await f.clean()
  }
})

test('closing or pausing keeps the same project, its decisions and relationships and checks the reviewed revision', async () => {
  const f = await fixture()
  try {
    const peer = await f.store.create({ title: 'Orion' }, NOW)
    const item = await f.store.create(
      {
        title: 'Atlas',
        notes: 'Keep this context.',
        activities: [ActivitySchema.parse({ id: 'choice', kind: 'decision', title: 'Select a venue' })],
        relations: [{ targetId: peer.id, kind: 'related', reason: 'Same team' }],
      },
      NOW,
    )
    const change = (state: string, revision = item.revision) =>
      f.send('/' + item.id + '/status', { state, revision, note: '  Pilot complete.  ' })
    const response = await change('completed')
    const closed = (await f.store.get(item.id))!
    const stale = await change('active')
    const invalid = await change('paused', closed.revision)
    const reopen = await change('active', closed.revision)
    const active = (await f.store.get(item.id))!
    assert({
      given: 'a project closed with a note and reopened after two rejected changes',
      should: 'leave the content, links and deletion list alone while recording both transitions',
      actual: [
        response.status,
        closed.state,
        closed.history.at(-1)?.summary,
        stale.status,
        invalid.status,
        reopen.status,
        active.state,
        active.history.at(-1)?.kind,
        active.path,
        active.notes,
        active.relations,
        active.activities,
        (await f.report()).deleted,
      ],
      expected: [
        200,
        'completed',
        'Project completed. Pilot complete.',
        409,
        409,
        200,
        'active',
        'reopened',
        item.path,
        item.notes,
        item.relations,
        item.activities,
        [],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('notebook status changes move the whole folder, survive sync and keep historical enrichment out of gaps', async () => {
  const f = await fixture({ withProjectsDir: true })
  try {
    const atlas = path.join(f.projectsDir, 'open', 'Atlas')
    const overview = path.join('_project', 'overview.md')
    await mkdir(path.join(atlas, '_project'), { recursive: true })
    const body = '\n[outline]: https://example.com/plan\n\n## What does done look like?\n\nLaunch.\n'
    await writeFile(
      path.join(atlas, overview),
      '---\nname: Atlas\n# Keep this note.\nstatus: open\ncreated: 2025-03-01\nrel: [projects/Orion]\n---\n' + body,
    )
    await writeFile(path.join(atlas, 'plan.md'), 'Original plan')
    const first = (await f.report()).items[0]!
    const source = { id: 'plan', path: 'projects/open/Atlas/plan.md', label: 'Plan', sensitive: false }
    let current = await f.store.put({ ...first, sources: [...first.sources, source] }, first.revision)
    const change = async (state: string, time: string, note?: string) => {
      f.setTime('2025-03-15 ' + time)
      const response = await f.send('/' + first.id + '/status', { state, note, revision: current.revision })
      if (!response.ok) throw new Error(await response.text())
      const report = await f.report()
      current = report.items.find((item) => item.id === first.id)!
      return [current.state, current.projectFolder, report.items.length]
    }
    const paused = await change('paused', '12:00', 'Awaiting approval')
    const resumed = await change('active', '13:00')
    const canceled = await change('canceled', '14:00', 'Replaced by Orion')
    const archived = path.join(f.projectsDir, 'canceled', '2025', 'Atlas')
    const doc = ProjectDocument.fromMarkdown(await readFile(path.join(archived, overview), 'utf8'))
    const moved = current.sources.map((entry) => entry.path)
    const reopened = await change('active', '15:00')
    const restoredText = await readFile(path.join(atlas, overview), 'utf8')
    const restored = ProjectDocument.fromMarkdown(restoredText)
    const history = await ProjectHistory.load({
      DIR_PROJECTS: f.projectsDir,
      DIR_TIME: path.join(f.store.notebookRoot, 'time'),
    })
    assert({
      given: 'one folder paused, resumed, canceled and reopened on the same day',
      should: 'retain one identity, move sources, preserve links and include the project only during open intervals',
      actual: [
        paused,
        resumed,
        canceled,
        doc.status,
        doc.closedReason,
        moved,
        reopened,
        restored.status,
        restored.closedReason ?? null,
        restored.yaml.rel,
        restoredText.includes('# Keep this note.'),
        restoredText.endsWith(body),
        await readFile(path.join(atlas, 'plan.md'), 'utf8'),
        current.sources.at(-1)?.path,
        ['11:59', '12:00', '13:00', '14:30', '15:00'].map(
          (time) => history.openProjectsAt(new PlainDateTime('2025-03-15 ' + time)).length,
        ),
      ],
      expected: [
        ['paused', 'projects/hold/Atlas', 1],
        ['active', 'projects/open/Atlas', 1],
        ['canceled', 'projects/canceled/2025/Atlas', 1],
        'canceled',
        'Replaced by Orion',
        ['projects/canceled/2025/Atlas/_project/overview.md', 'projects/canceled/2025/Atlas/plan.md'],
        ['active', 'projects/open/Atlas', 1],
        'open',
        null,
        ['projects/Orion'],
        true,
        true,
        'Original plan',
        source.path,
        [1, 0, 1, 0, 1],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('folder closure refuses collisions and symbolic links and works without an overview', async () => {
  const f = await fixture({ withProjectsDir: true })
  try {
    for (const name of ['Atlas', 'Orion', 'Birch'])
      await mkdir(path.join(f.projectsDir, 'open', name), { recursive: true })
    const target = path.join(f.projectsDir, 'completed', '2025', 'Atlas')
    await mkdir(target, { recursive: true })
    await writeFile(path.join(target, 'plan.md'), 'Previous project')
    const items = (await f.report()).items
    await symlink(f.root, path.join(f.projectsDir, 'open', 'Orion', '_project'))
    const results: [number, WorkstreamRecord['state']][] = []
    for (const title of ['Atlas', 'Orion', 'Birch']) {
      const item = items.find((work) => work.title === title)!
      const response = await f.send('/' + item.id + '/status', { revision: item.revision, state: 'completed' })
      results.push([response.status, (await f.store.get(item.id))!.state])
    }
    assert({
      given: 'an archive conflict, a linked overview directory and a plain folder',
      should: 'preserve both conflicting projects and close only the safe folder',
      actual: [
        results,
        await readFile(path.join(target, 'plan.md'), 'utf8'),
        ProjectDocument.fromMarkdown(
          await readFile(path.join(f.projectsDir, 'completed', '2025', 'Birch', '_project', 'overview.md'), 'utf8'),
        ).yaml.created,
      ],
      expected: [
        [
          [409, 'active'],
          [400, 'active'],
          [200, 'completed'],
        ],
        'Previous project',
        undefined,
      ],
    })
  } finally {
    await f.clean()
  }
})

test('partial edits retain activities and layout/color updates validate input without changing work revision', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create(
      {
        title: 'Atlas',
        outcome: 'Agree scope',
        state: 'active',
        activities: [ActivitySchema.parse({ id: 'scope', title: 'Prepare scope' })],
      },
      NOW,
    )
    const unplaced = await f.store.create({ title: 'Widget scope' }, NOW)
    const edited = await f.send(
      `/${work.id}`,
      { revision: work.revision, patch: { title: 'Atlas pilot' } },
      { method: 'PUT' },
    )
    const updated = (await edited.json()) as WorkstreamRecord
    await f.send('/layout', { id: work.id, x: 20, y: 40, order: 2, color: 'mint' }, { method: 'PUT' })
    const moved = await f.send('/layout', { id: work.id, x: 120, y: -80 }, { method: 'PUT' })
    const recolored = await f.send('/layout', { id: work.id, color: 'violet' }, { method: 'PUT' })
    const layoutText = await readFile(path.join(f.store.stateDir, 'layout.json'), 'utf8')
    const invalidColor = await f.send('/layout', { id: work.id, color: 'chartreuse' }, { method: 'PUT' })
    const missingPos = await f.send('/layout', { id: unplaced.id, color: 'orange' }, { method: 'PUT' })
    const missingWork = await f.send('/layout', { id: 'missing', x: 0, y: 0, color: 'yellow' }, { method: 'PUT' })
    const after = (await f.store.get(work.id))!
    assert({
      given: 'a partial title edit followed by valid and invalid layout/color writes',
      should:
        'keep omitted work and layout fields intact, reject invalid writes before mutating disk, and keep revision unchanged',
      actual: [
        edited.status,
        updated.outcome,
        updated.activities.length,
        moved.status,
        recolored.status,
        after.revision === updated.revision,
        (await f.report()).layout[work.id],
        invalidColor.status,
        missingPos.status,
        missingWork.status,
        (await readFile(path.join(f.store.stateDir, 'layout.json'), 'utf8')) === layoutText,
      ],
      expected: [
        200,
        'Agree scope',
        1,
        200,
        200,
        true,
        { x: 120, y: -80, order: 2, color: 'violet' },
        400,
        400,
        404,
        true,
      ],
    })
  } finally {
    await f.clean()
  }
})

test('context updates are idempotent across sequential and concurrent retries while rejecting altered or stale writes', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create({ title: 'Atlas', notes: 'Initial intention.' }, NOW)
    const body = { revision: work.revision, text: '  The pilot scope is approved.\n', operationId: 'context-update' }
    const [first, concurrent] = await Promise.all([
      f.send(`/${work.id}/context`, body),
      f.send(`/${work.id}/context`, body),
    ])
    const saved = (await f.store.get(work.id))!
    const later = await f.store.put({ ...saved, outcome: 'Complete the smaller pilot.' }, saved.revision)
    const retried = await f.send(`/${work.id}/context`, { ...body, text: body.text.trim() })
    const replay = (await retried.json()) as WorkstreamRecord
    const altered = await f.send(`/${work.id}/context`, { ...body, revision: later.revision, text: 'Rejected.' })
    const staleNew = await f.send(`/${work.id}/context`, { ...body, operationId: 'another-update' })
    const legacyStale = await f.send(`/${work.id}/context`, { revision: work.revision, text: body.text })
    const current = (await f.store.get(work.id))!
    assert({
      given: 'simultaneous and later retries of one context operation alongside altered and stale requests',
      should:
        'persist the note once, return the latest work on replay, and reject altered or unrelated stale writes with 409',
      actual: [
        [first.status, concurrent.status, retried.status],
        replay.revision === later.revision,
        replay.outcome,
        [altered.status, staleNew.status, legacyStale.status],
        current.revision === later.revision,
        current.notes.trim(),
        current.history
          .filter((entry) => entry.kind === 'context')
          .map(({ operationId, summary }) => ({ operationId, summary })),
      ],
      expected: [
        [200, 200, 200],
        true,
        'Complete the smaller pilot.',
        [409, 409, 409],
        true,
        'Initial intention.\n\nThe pilot scope is approved.',
        [{ operationId: 'context-update', summary: 'The pilot scope is approved.' }],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('routes reject foreign origins and stale decision resolutions', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create(
      { title: 'Atlas', activities: [ActivitySchema.parse({ id: 'choose', title: 'Choose scope', kind: 'decision' })] },
      NOW,
    )
    const foreign = await f.send('/create', { title: 'Uninvited work' }, { origin: 'https://example.com' })
    const stale = await f.send(`/${work.id}/activities/choose/resolve`, { revision: 'stale', result: 'Small scope' })
    const good = await f.send(`/${work.id}/activities/choose/resolve`, {
      revision: work.revision,
      result: 'Small scope',
    })
    assert({
      given: 'a foreign origin, a stale revision, and a current decision resolution',
      should: 'reject foreign (403) and stale (409) requests and persist only the valid resolution',
      actual: [foreign.status, stale.status, good.status, (await f.store.get(work.id))!.activities[0].result],
      expected: [403, 409, 200, 'Small scope'],
    })
  } finally {
    await f.clean()
  }
})

test('capture validates input before AI, forwards cancellation read-only, and reports failures honestly', async () => {
  const preview: CaptureResponse = {
    title: 'Expand the Atlas pilot',
    outcome: 'Bring more customers into the pilot.',
    understanding: 'Two customers are evaluating the pilot.',
    horizon: 'few-weeks',
    horizonLabel: 'A few weeks',
    question: null,
    sources: [{ id: 'context-123', path: 'time/pilot-notes.md', label: 'Pilot notes' }],
    contextLimited: false,
  }
  let calls = 0
  let received: CaptureRequest | undefined
  let aborted = false
  const outcomes: Array<CaptureResponse | Error | DOMException> = [
    preview,
    preview,
    new Error('Connect a model account to continue.'),
    new DOMException('Timed out', 'TimeoutError'),
    { ...preview, title: '' },
  ]
  const f = await fixture({
    capture: async (input, signal) => {
      calls++
      received = input
      aborted = signal?.aborted ?? false
      const next = outcomes.shift()
      if (next instanceof Error || next instanceof DOMException) throw next
      return next ?? preview
    },
  })
  const unavailable = await fixture()
  try {
    const answer = { field: 'timing', question: 'When?', answer: 'A few weeks' }
    const rejected = await Promise.all([
      f.send('/capture', { intent: 'Atlas' }, { origin: 'https://example.com' }),
      f.send('/capture', { intent: 'Atlas' }, { json: false }),
      f.send('/capture', { intent: '  ' }),
      f.send('/capture', { intent: 'Atlas', horizon: 'next-year' }),
      f.send('/capture', { intent: 'Atlas', answers: [answer, answer, answer, answer] }),
      f.send('/capture', { intent: 'Atlas', answers: [{ ...answer, field: 'tasks' }] }),
    ])
    const rejectedCalls = calls

    const ok = await f.send('/capture', { intent: '  Expand the Atlas pilot.  ', horizon: 'few-weeks' })
    const controller = new AbortController()
    controller.abort()
    await f.send('/capture', { intent: 'Canceled.' }, { signal: controller.signal })
    const canceledReceived = received
    const canceledAborted = aborted
    const providerErr = await f.send('/capture', { intent: 'Atlas' })
    const timeoutErr = await f.send('/capture', { intent: 'Atlas' })
    const badModel = await f.send('/capture', { intent: 'Atlas' })
    const noHandler = await unavailable.send('/capture', { intent: 'Atlas' })

    assert({
      given:
        'invalid capture payloads, a valid + canceled call, provider/timeout/invalid-model failures, and no handler',
      should:
        'block bad payloads before AI, forward AbortSignal read-only, and return honest 503 messages without saving work',
      actual: [
        rejected.map((r) => r.status),
        rejectedCalls,
        ok.status,
        await ok.json(),
        canceledReceived,
        canceledAborted,
        [providerErr.status, timeoutErr.status, badModel.status, noHandler.status],
        ((await providerErr.json()) as { message: string }).message,
        ((await timeoutErr.json()) as { message: string }).message.includes('has not been saved'),
        ((await badModel.json()) as { message: string }).message.includes('has not been saved'),
        (await f.store.list()).length,
      ],
      expected: [
        [403, 400, 400, 400, 400, 400],
        0,
        200,
        preview,
        { intent: 'Canceled.', answers: [] },
        true,
        [503, 503, 503, 503],
        'Connect a model account to continue.',
        true,
        true,
        0,
      ],
    })
  } finally {
    await f.clean()
    await unavailable.clean()
  }
})

test('deletion, undo, and purge enforce origin/revision checks and idempotent retries', async () => {
  const f = await fixture()
  try {
    let work = await f.store.create({ title: 'Atlas launch' }, NOW)
    work = await f.store.configureSky(work.id, SkySchema.parse({ mode: 'assist' }), work.revision)
    await f.send('/layout', { id: work.id, x: 120, y: -40, order: 3 }, { method: 'PUT' })

    const foreignDel = await f.send(
      `/${work.id}/delete`,
      { revision: work.revision },
      { origin: 'https://example.com' },
    )
    const badDel = await f.send(`/${work.id}/delete`, {}, { json: false })
    const staleDel = await f.send(`/${work.id}/delete`, { revision: 'stale' })
    const removed = await f.send(`/${work.id}/delete`, { revision: work.revision })
    const receipt = (await removed.json()) as WorkstreamDeletionReceipt
    const retryDel = await f.send(`/${work.id}/delete`, { revision: work.revision })
    const hidden = await f.app.request(`/${work.id}`)
    const wrongUndo = await f.send(`/${work.id}/restore`, { revision: 'other' })
    const restoredResp = await f.send(`/${work.id}/restore`, { revision: receipt.revision })
    const restored = (await restoredResp.json()) as WorkstreamRecord
    const restoredReport = await f.report()

    const activePurge = await f.send(`/${work.id}/purge`, { revision: receipt.revision })
    const deletedAgain = (await (
      await f.send(`/${work.id}/delete`, { revision: restored.revision })
    ).json()) as WorkstreamDeletionReceipt
    const foreignPurge = await f.send(
      `/${work.id}/purge`,
      { revision: deletedAgain.revision },
      { origin: 'https://example.com' },
    )
    const stalePurge = await f.send(`/${work.id}/purge`, { revision: receipt.revision })
    const badPurge = await f.send(`/${work.id}/purge`, {})
    const purged = await f.send(`/${work.id}/purge`, { revision: deletedAgain.revision })
    const retryPurge = await f.send(`/${work.id}/purge`, { revision: deletedAgain.revision })
    const undoAfterPurge = await f.send(`/${work.id}/restore`, { revision: deletedAgain.revision })
    const purgedReport = await f.report()

    assert({
      given: 'delete, undo, and permanent purge flows with origin, schema, revision, and retry cases',
      should: 'guard writes, restore layout with Sky off on undo, and remove undo while keeping purge idempotent',
      actual: [
        [foreignDel.status, badDel.status, staleDel.status, removed.status, hidden.status],
        await retryDel.json(),
        [wrongUndo.status, restoredResp.status, restored.sky.mode, restoredReport.layout[work.id]],
        [
          activePurge.status,
          foreignPurge.status,
          stalePurge.status,
          badPurge.status,
          purged.status,
          retryPurge.status,
          undoAfterPurge.status,
        ],
        await purged.json(),
        await retryPurge.json(),
        [purgedReport.items.length, purgedReport.deleted?.length ?? 0],
      ],
      expected: [
        [403, 400, 409, 200, 404],
        receipt,
        [409, 200, 'off', { x: 120, y: -40, order: 3 }],
        [409, 403, 409, 400, 200, 200, 409],
        { id: work.id, revision: deletedAgain.revision },
        { id: work.id, revision: deletedAgain.revision },
        [0, 0],
      ],
    })
  } finally {
    await f.clean()
  }
})

test('creation persists adjacent placement, freezes legacy fallback slots, deduplicates concurrent creates, and recovers missing layout', async () => {
  const f = await fixture()
  try {
    const legacyA = await f.store.create({ id: 'legacy-atlas', title: 'Atlas pilot' }, NOW)
    const legacyB = await f.store.create({ id: 'legacy-widget', title: 'Widget launch' }, NOW)
    const first = await f.create({ title: 'A new pilot', requestId: 'req-first' })
    const afterLegacy = await f.report()

    const moved = { x: 12000, y: -4000, color: 'violet' as const, order: -2 }
    await f.send('/layout', { id: first.id, ...moved }, { method: 'PUT' })
    const body = { title: 'Concurrent pilot', requestId: 'req-concurrent' }
    const [a, b, dup] = await Promise.all([
      f.create(body),
      f.create({ title: 'Other launch', requestId: 'req-other' }),
      f.create(body),
    ])
    const retryMoved = await f.create({ title: 'A new pilot', requestId: 'req-first' })

    // Missing layout.json recovery on retry
    await unlink(path.join(f.store.stateDir, 'layout.json'))
    const recovered = await f.create(body)
    const finalReport = await f.report()

    assert({
      given: 'legacy unplaced items, concurrent creates with a duplicate, and a deleted layout.json before retry',
      should:
        'freeze legacy slots, reserve non-overlapping slots once, preserve moved layout, and recover placement on retry',
      actual: [
        first.id.localeCompare(legacyA.id) < 0,
        afterLegacy.layout[legacyA.id],
        afterLegacy.layout[legacyB.id],
        dup.id === a.id,
        Math.abs(a.position.x - b.position.x) >= CARD_WIDTH || Math.abs(a.position.y - b.position.y) >= CARD_HEIGHT,
        retryMoved.position,
        recovered.id === a.id && recovered.revision === a.revision,
        finalReport.layout[a.id] !== undefined,
        (await f.store.list()).length,
      ],
      expected: [true, defaultWorkstreamPosition(0), defaultWorkstreamPosition(1), true, true, moved, true, true, 5],
    })
  } finally {
    await f.clean()
  }
})

test('notebook project folders list on status, refuse folder-defined edits and deletes, and degrade gracefully on read errors', async () => {
  const f = await fixture({ withProjectsDir: true })
  const broken = await fixture({
    withProjectsDir: true,
    syncProjects: () => Promise.reject(new Error('The projects folder could not be opened.')),
  })
  try {
    await mkdir(path.join(f.projectsDir, 'open', 'Atlas', '_project'), { recursive: true })
    await writeFile(
      path.join(f.projectsDir, 'open', 'Atlas', '_project', 'overview.md'),
      '---\nname: Atlas\n---\n\n# Atlas\n\n## What does "done" look like?\n\nThe pilot is live.\n',
    )
    const first = await f.report()
    const work = first.items[0]!
    const patch = (fields: Record<string, unknown>, revision = work.revision) =>
      f.send(`/${work.id}`, { revision, patch: fields }, { method: 'PUT' })

    const [renamed, reworded, closed] = await Promise.all([
      patch({ title: 'Atlas pilot' }),
      patch({ outcome: 'Something else.' }),
      patch({ state: 'completed' }),
    ])
    const understood = await patch({
      title: work.title,
      outcome: work.outcome,
      state: work.state,
      understanding: 'The partner wants a smaller scope.',
      due: '2025-06-30',
    })
    const saved = (await understood.json()) as WorkstreamRecord
    const removed = await f.send(`/${work.id}/delete`, { revision: saved.revision })

    const plain = await broken.store.create({ title: 'Agree the Atlas pilot' }, NOW)
    const brokenReport = await broken.report()

    assert({
      given: 'an open notebook project folder and a separate broken projects directory',
      should:
        'refuse folder-defined edits/delete with 400, save other fields, and still list plain work on project sync errors',
      actual: [
        first.items.map((i) => [i.id, i.project, i.outcome, i.state]),
        Object.keys(first.layout),
        [renamed.status, reworded.status, closed.status, removed.status],
        [understood.status, saved.understanding, saved.due],
        brokenReport.items.map((i) => i.id),
        brokenReport.errors,
      ],
      expected: [
        [['Atlas', 'Atlas', 'The pilot is live.', 'active']],
        ['Atlas'],
        [400, 400, 400, 400],
        [200, 'The partner wants a smaller scope.', '2025-06-30'],
        [plain.id],
        [{ path: 'projects', message: 'The projects folder could not be opened.' }],
      ],
    })
  } finally {
    await f.clean()
    await broken.clean()
  }
})
