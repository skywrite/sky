import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import {
  sessionId,
  sessionRef,
  snapshot,
  type BuilderSession,
  type SessionRef,
  type SessionSummary,
  type Snapshot,
} from '#lib/agents/builderSession.ts'
import { agentBrief } from '#lib/agents/host.ts'
import { maxPortraitBytes, readPortraitFile, validPortrait } from '#lib/agents/portrait.ts'
import type { AgentBrief } from '#lib/agents/types.ts'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { currentProfileName, PROFILES } from '#shared/ai/models.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { trashFile } from '../attachments/keep.ts'

const record = snapshot.extend({ ...sessionRef.shape, updated: z.string(), created: agentBrief.optional() })
const update = snapshot.extend({ revision: sessionRef.shape.revision })
const removal = sessionRef.pick({ revision: true })

function absent(): never {
  throw new HTTPException(404, { message: 'This agent setup could not be found. Open Agents to choose a saved setup.' })
}

// Each version is immutable so a link copied before a correction still explains that question.
// Keep these in the owner's portable state, outside every guest mount and the model's input.
export function builderSessions(root: string, trashDir: string) {
  function directory(id: string) {
    if (!sessionId.safeParse(id).success) absent()
    return path.join(root, id)
  }
  async function load(id: string, revision?: number): Promise<BuilderSession> {
    const dir = directory(id)
    try {
      if (!(await lstat(dir)).isDirectory()) absent()
      if (revision === undefined) {
        const files = await readdir(dir)
        revision = files.reduce((n, f) => (/^\d+\.json$/.test(f) ? Math.max(n, Number.parseInt(f, 10)) : n), 0)
      }
      if (!Number.isSafeInteger(revision) || revision < 1) absent()
      const file = path.join(dir, revision + '.json')
      if (!(await lstat(file)).isFile()) absent()
      const saved = record.parse(await readJson(file))
      if (saved.id !== id || saved.revision !== revision) absent()
      return saved
    } catch (error) {
      if (missing(error)) absent()
      throw error
    }
  }

  async function write(id: string, revision: number, input: Snapshot, created?: AgentBrief) {
    const session: BuilderSession = { ...input, id, revision, updated: instantNow(), created }
    await writeJson(path.join(directory(id), revision + '.json'), session, 2)
    return { id, revision }
  }
  async function start(input: Snapshot) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    // Use UTC like the saved timestamp and a neutral title so shared URLs never contain the request.
    const now = instantNow()
    const stem = now.slice(0, 10) + '_' + now.slice(11, 19).replaceAll(':', '') + '_Agent-Setup'
    for (let n = 1; ; n++) {
      const id = n === 1 ? stem : stem + '-' + n
      try {
        await mkdir(directory(id), { mode: 0o700 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
      return write(id, 1, input)
    }
  }
  async function edit<T>(ref: SessionRef, fn: (current: BuilderSession) => Promise<T>) {
    return withProcessLock(directory(ref.id) + '.lock', async () => {
      const current = await load(ref.id)
      if (current.created)
        throw new HTTPException(409, { message: 'This setup is complete. Its transcript is read-only.' })
      if (ref.revision !== current.revision)
        throw new HTTPException(409, {
          message: 'This setup changed in another tab. Reopen it from Agents before continuing.',
        })
      return fn(current)
    })
  }

  const photoPath = (id: string, revision: number) => path.join(directory(id), revision + '.png')
  async function photoFor(id: string, revision: number) {
    const bytes = await readPortraitFile(photoPath(id, revision))
    if (!bytes)
      throw new HTTPException(409, {
        message: 'Sky couldn’t read the saved photo. Upload it again or remove it before creating the agent.',
      })
    return bytes
  }

  async function complete(ref: SessionRef, brief: AgentBrief, create: (photo?: Buffer) => Promise<{ key: string }>) {
    return edit(ref, async (current) => {
      const photo = current.data.photoRevision
      const result = await create(photo ? await photoFor(ref.id, photo) : undefined)
      try {
        await write(ref.id, ref.revision + 1, { data: current.data, step: 'review' }, brief)
      } catch {
        throw new HTTPException(500, {
          message:
            brief.name + ' was created, but Sky couldn’t save the final transcript. Open Agents to find the new agent.',
        })
      }
      return result
    })
  }

  const routes = new Hono()
  routes.post(
    '/:id/photo',
    bodyLimit({
      maxSize: maxPortraitBytes,
      onError: (c) => c.json({ message: 'Choose a photo up to 8 MB. Your setup is unchanged.' }, 413),
    }),
    async (c) => {
      const id = c.req.param('id')
      const revision = Number(c.req.query('revision'))
      const bytes = Buffer.from(await c.req.arrayBuffer())
      if (!validPortrait(bytes)) return c.json({ message: 'Sky couldn’t read this photo. Choose another image.' }, 400)
      return c.json(
        await edit({ id, revision }, async ({ data, step }) => {
          // Never overwrite a previous upload, including one left by an interrupted save.
          for (let next = revision + 1; ; next++) {
            try {
              await writeFile(photoPath(id, next), bytes, { flag: 'wx', mode: 0o600 })
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
              throw error
            }
            return write(id, next, { data: { ...data, photoRevision: next }, step })
          }
        }),
        201,
      )
    },
  )
  routes.get('/:id/photo/:revision', async (c) => {
    const session = await load(c.req.param('id'), Number(c.req.param('revision')))
    if (session.data.photoRevision !== session.revision) return c.notFound()
    return c.body(await photoFor(session.id, session.revision), 200, {
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
    })
  })
  routes.use(
    '*',
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json({ message: 'This setup is too large to save. Shorten the brief and try again.' }, 413),
    }),
  )
  routes.get('/', async (c) => {
    const entries = await readdir(root, { withFileTypes: true }).catch((error) => {
      if (missing(error)) return []
      throw error
    })
    const sessions: SessionSummary[] = []
    let unreadable = 0
    for (const entry of entries) {
      if (!entry.isDirectory() || !sessionId.safeParse(entry.name).success) continue
      try {
        const { id, revision, updated, data, step, created } = await load(entry.name)
        if (!created) sessions.push({ id, revision, updated, step, title: data.outcome.trim().slice(0, 120) })
      } catch {
        unreadable++
      }
    }
    return c.json({ sessions: sessions.sort((a, b) => b.updated.localeCompare(a.updated)), unreadable })
  })
  routes.get('/:id', async (c) => {
    const version = c.req.query('revision')
    const session = await load(c.req.param('id'), version === undefined ? undefined : Number(version))
    // Only the editable draft follows a replacement. Keep the original choice in historical transcripts.
    if (!session.created && version === undefined && session.data.codingModel)
      session.data.codingModel = currentProfileName(session.data.codingModel, PROFILES)
    if (!session.created && version === undefined && session.data.codexModel)
      session.data.codexModel = currentProfileName(session.data.codexModel, PROFILES)
    return c.json(session)
  })
  routes.delete('/:id', async (c) => {
    const parsed = removal.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Refresh Agents and confirm deletion again.' }, 400)
    const id = c.req.param('id')
    await edit({ id, revision: parsed.data.revision }, async () => {
      try {
        await trashFile(directory(id), trashDir)
      } catch {
        throw new HTTPException(500, {
          message: 'Sky couldn’t move this setup to Trash. Check folder permissions and try again.',
        })
      }
    })
    return c.json({ id })
  })
  const invalid = 'Couldn’t save this setup. Check the length of your answers and try again.'
  routes.post('/', async (c) => {
    const input = snapshot.safeParse(await c.req.json().catch(() => null))
    if (!input.success || !input.data.data.outcome.trim()) return c.json({ message: invalid }, 400)
    if (input.data.data.photoRevision) return c.json({ message: 'Upload the photo in this setup first.' }, 400)
    return c.json(await start(input.data), 201)
  })
  routes.put('/:id', async (c) => {
    const parsed = update.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success || !parsed.data.data.outcome.trim()) return c.json({ message: invalid }, 400)
    const { revision, ...input } = parsed.data
    const id = c.req.param('id')
    return c.json(
      await edit({ id, revision }, async (current) => {
        if (input.data.photoRevision && input.data.photoRevision !== current.data.photoRevision)
          throw new HTTPException(409, { message: 'This photo doesn’t match the saved setup. Upload it again.' })
        // Reading or copying a saved transcript should not invalidate another tab.
        if (
          current.step === input.step &&
          isDeepStrictEqual(current.data, input.data) &&
          isDeepStrictEqual(current.failure, input.failure)
        )
          return { id, revision }
        return write(id, revision + 1, input)
      }),
    )
  })
  return { routes, complete }
}
