import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { syncNotebookProjects } from '#lib/workstreams/notebookProjects.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import type { WorkstreamRecord, WorkstreamReport } from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { createWorkstreamRoutes } from './mod.ts'

const NOW = '2025-03-15 12:00'
const OVERVIEW = '---\nname: Atlas\n---\n\n# Atlas\n\n## What does "done" look like?\n\nThe pilot is live.\n'

async function fixture(syncProjects?: (store: WorkstreamStore, projectsDir: string) => Promise<never>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-projects-route-'))
  const notebook = path.join(root, 'notebook')
  const projectsDir = path.join(notebook, 'projects')
  const store = new WorkstreamStore(
    path.join(root, 'state', 'content', 'workstreams'),
    path.join(root, 'state'),
    notebook,
    undefined,
    path.join(root, 'state', 'content'),
  )
  await mkdir(path.join(projectsDir, 'open', 'Atlas', '_project'), { recursive: true })
  await writeFile(path.join(projectsDir, 'open', 'Atlas', '_project', 'overview.md'), OVERVIEW)
  const app = createWorkstreamRoutes({
    store,
    now: () => NOW,
    today: () => NOW.slice(0, 10),
    automation: async () => null,
    setup: async () => ({}),
    draft: async () => ({}),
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
    syncProjects: (place) =>
      syncProjects
        ? syncProjects(store, projectsDir)
        : syncNotebookProjects({ store, projectsDir, now: () => NOW, place }),
  })
  const send = (url: string, body: unknown, method = 'POST') =>
    app.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const status = async () => (await (await app.request('/status')).json()) as WorkstreamReport
  return { app, store, send, status, clean: () => rm(root, { recursive: true, force: true }) }
}

test('the page lists a notebook project, and what its folder defines cannot be changed from the page', async () => {
  const f = await fixture()
  try {
    const first = await f.status()
    const work = first.items[0]!
    const patch = (fields: Record<string, unknown>, revision = work.revision) =>
      f.send(`/${work.id}`, { revision, patch: fields }, 'PUT')

    const renamed = await patch({ title: 'Atlas pilot' })
    const reworded = await patch({ outcome: 'Something else.' })
    const closed = await patch({ state: 'completed' })
    // The editor sends every field of its form. Unchanged folder-defined fields must not block the others.
    const understood = await patch({
      title: work.title,
      outcome: work.outcome,
      state: work.state,
      understanding: 'The partner wants a smaller scope.',
      due: '2025-06-30',
    })
    const saved = (await understood.json()) as WorkstreamRecord
    const removed = await f.send(`/${work.id}/delete`, { revision: saved.revision })
    const after = await f.status()

    assert({
      given: 'an open project folder, then edits and a delete sent from the page',
      should:
        'list it with a place on the Map, refuse to change its name, outcome or status, refuse to delete it, and save everything else',
      actual: {
        listed: first.items.map((item) => [item.id, item.project, item.outcome, item.state]),
        placed: Object.keys(first.layout),
        refused: [renamed.status, reworded.status, closed.status, removed.status],
        why: ((await renamed.json()) as { message: string }).message,
        whyNotDeleted: ((await removed.json()) as { message: string }).message,
        saved: [understood.status, saved.understanding, saved.due],
        after: after.items.map((item) => [item.title, item.outcome, item.state, item.understanding]),
        deleted: after.deleted,
      },
      expected: {
        listed: [['Atlas', 'Atlas', 'The pilot is live.', 'active']],
        placed: ['Atlas'],
        refused: [400, 400, 400, 400],
        why: 'This project’s name, outcome and status come from its folder in your notebook. Edit its overview file, or move the folder, to change them.',
        whyNotDeleted:
          'This project is a folder in your notebook, so it cannot be deleted here. To take it off this page, move its folder out of projects/open.',
        saved: [200, 'The partner wants a smaller scope.', '2025-06-30'],
        after: [['Atlas', 'The pilot is live.', 'active', 'The partner wants a smaller scope.']],
        deleted: [],
      },
    })
  } finally {
    await f.clean()
  }
})

test('work without a folder is still listed when the notebook’s projects cannot be read', async () => {
  const f = await fixture(() => Promise.reject(new Error('The projects folder could not be opened.')))
  try {
    const plain = await f.store.create({ title: 'Agree the Atlas pilot' }, NOW)
    const report = await f.status()
    assert({
      given: 'a failure reading the notebook’s project folders',
      should: 'still list the saved work and say what went wrong',
      actual: { ids: report.items.map((item) => item.id), errors: report.errors },
      expected: {
        ids: [plain.id],
        errors: [{ path: 'projects', message: 'The projects folder could not be opened.' }],
      },
    })
  } finally {
    await f.clean()
  }
})
