import { lstat, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { z } from 'zod'
import { missing, readJson, writeJson } from '#lib/jobs/files.ts'
import { hash, withLock } from '#lib/outbox/files.ts'
import { CaptureAnswersSchema, CaptureResponseSchema, CaptureHorizonSchema } from '#lib/workstreams/captureTypes.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { Id, WorkstreamSchema, WorkstreamError } from '#lib/workstreams/types.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { defaultTrashDir, trashFile } from '../attachments/keep.ts'
import { projectDocuments } from '../collections/store.ts'

const list = z.array(z.string().max(500)).max(100)
const draft = z.object({
  // One opaque retry key also identifies an unfinished interview, keeping private titles out of links.
  requestId: z.uuid(),
  parentId: Id.optional(),
  intent: z.string().max(20000),
  answers: CaptureAnswersSchema,
  choices: z.array(z.string().max(300)).max(5).optional(),
  answer: z.string().max(10000),
  response: CaptureResponseSchema.optional(),
  step: z.enum(['intro', 'conversation', 'review']),
  documents: projectDocuments,
  documentsChanged: z.boolean().optional(),
  assist: z.boolean(),
  title: z.string().max(160),
  outcome: z.string().max(20000),
  understanding: z.string().max(2400),
  horizon: CaptureHorizonSchema.optional(),
  goals: list,
  actions: list,
  decisions: list,
  missing: list,
  team: WorkstreamSchema.shape.team.unwrap(),
  people: z.string().max(3000),
  edited: z.array(z.string().max(80)).max(50),
})
const saved = z.object({ data: draft, revision: z.number().int().positive(), updated: z.string() })
export type ProjectDraft = z.infer<typeof draft>
export type SavedDraft = z.infer<typeof saved>
export type DraftOpening = SavedDraft | { empty: true } | { projectId: string }
export type DraftSummary = { id: string; parentId?: string; title: string; updated: string; revision: number }

export function projectDrafts(store: WorkstreamStore, trashDir = defaultTrashDir(store.stateDir)) {
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  const root = path.join(store.stateDir, 'project-drafts')
  const file = (id: string) => path.join(root, z.uuid().parse(id) + '.json')
  // A draft and the project it can become share one creation key. Only one operation may win.
  const locked = <T>(id: string, run: () => Promise<T>) =>
    withLock(path.join(store.stateDir, `creation-${hash('capture:' + id)}.lock`), run)
  const read = async (id: string) => {
    try {
      if (!(await lstat(file(id))).isFile()) return
      const raw = await readJson(file(id))
      if (raw === null) return
      const row = saved.parse(raw)
      if (row.data.requestId === id) return row
    } catch (e) {
      if (!missing(e)) throw e
    }
    return undefined
  }
  // Only the revision is retained. Reject delayed initial saves and project starts after discard.
  // The draft itself takes precedence if Trash failed or the owner put the file back.
  const receipt = (id: string) => file(id) + '.discarded'
  const whileActive = <T>(id: string, run: () => Promise<T>) =>
    locked(id, async () => {
      if (z.uuid().safeParse(id).success && (await readJson(receipt(id))) !== null && !(await read(id)))
        throw new WorkstreamError('This draft was discarded. Open Projects to start a new draft.', 409)
      return run()
    })
  app.get('/', async (c) => {
    const files = await readdir(root).catch((e) => {
      if (!missing(e)) throw e
      return []
    })
    const rows: DraftSummary[] = []
    for (const name of files) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      if (!z.uuid().safeParse(id).success) continue
      const row = await read(id)
      if (!row) continue
      rows.push({
        id,
        parentId: row.data.parentId,
        revision: row.revision,
        title: (row.data.title.trim() || row.data.intent.trim() || 'Untitled project').slice(0, 110),
        updated: row.updated,
      })
    }
    if (!rows.length) return c.json([])
    const created = new Set((await store.list()).map((work) => work.creationOperationId))
    return c.json(
      rows.filter((r) => !created.has('capture:' + r.id)).sort((a, b) => b.updated.localeCompare(a.updated)),
    )
  })
  app.get('/:id', async (c) => {
    const id = c.req.param('id')
    if (!z.uuid().safeParse(id).success)
      throw new WorkstreamError('This draft link is invalid. Open Projects and choose a draft.', 400)
    const entry = await read(id)
    if (!entry && (await readJson(receipt(id))) !== null)
      throw new WorkstreamError('This draft was discarded. Open Projects to start a new draft.', 404)
    const project = await store.getByCreationOperation('capture:' + id)
    if (project) return c.json({ projectId: project.id })
    // A new address exists before there is any content to save or list.
    return c.json(entry ?? { empty: true })
  })
  app.post('/', async (c) => {
    const { revision, data } = z
      .object({ revision: z.number().int().nonnegative(), data: draft })
      .parse(await c.req.json())
    const id = data.requestId
    return whileActive(id, async () => {
      const current = await read(id)
      if ((current?.revision ?? 0) !== revision) {
        if (current && JSON.stringify(current.data) === JSON.stringify(data))
          return c.json({ revision: current.revision })
        throw new WorkstreamError(
          'This draft changed in another tab. Your edits are still here. Reopen the latest draft to continue.',
          409,
        )
      }
      await writeJson(file(id), { data, revision: revision + 1, updated: instantNow() })
      return c.json({ revision: revision + 1 })
    })
  })
  app.post('/:id/discard', async (c) => {
    const id = z.uuid().parse(c.req.param('id'))
    const { revision } = z.object({ revision: z.number().int().nonnegative() }).parse(await c.req.json())
    return locked(id, async () => {
      const current = await read(id)
      if (!current) {
        // Discard can beat the first autosave. Retire the link even when there is no file to move.
        const previous = await readJson(receipt(id))
        if (previous === revision) return c.json({ discarded: true })
        if (revision === 0 && previous === null) {
          await writeJson(receipt(id), revision)
          return c.json({ discarded: true })
        }
        throw new WorkstreamError('This draft is unavailable. Reopen New Project to refresh the draft list.', 404)
      }
      if (current.revision !== revision)
        throw new WorkstreamError(
          'This draft changed in another tab. Reopen it to review the latest version before discarding.',
          409,
        )
      if (await store.getByCreationOperation('capture:' + id))
        throw new WorkstreamError('This project was already created. Open it from Projects.', 409)
      try {
        await writeJson(receipt(id), revision)
        await trashFile(file(id), trashDir)
      } catch {
        throw new WorkstreamError('Sky couldn’t move this draft to Trash. Check file permissions and try again.', 503)
      }
      return c.json({ discarded: true })
    })
  })
  return { routes: app, whileActive }
}
