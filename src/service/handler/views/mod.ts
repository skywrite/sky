import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { DatasetStore } from '#lib/datasets/store.ts'
import { AppSlug, compileAppPayload, type AppsStore, SkyAppInput, type SkyAppSummary } from '#lib/views/apps.ts'
import { AssignmentView } from '#lib/views/schema.ts'
import { agentApp, agentApps } from '../agents/bridge.ts'
import { trashFile } from '../attachments/keep.ts'

export interface ViewsRoutesOptions {
  apps: AppsStore
  datasets?: DatasetStore
  trashDir: string
  agents?: AgentsHost
}

function sameOrigin(reqUrl: string, origin: string | undefined, fetchSite: string | undefined): boolean {
  if (fetchSite === 'cross-site') return false
  if (origin && origin !== new URL(reqUrl).origin) return false
  return true
}

/**
 * Host routes mounted at `/apps/_api`:
 * - `GET /apps/_api` (`?owner=<key>`) — list kept apps + running agent-maintained apps
 * - `POST /apps/_api/kept` — save a Chat view as a persistent Kept App
 * - `GET /apps/_api/kept/:slug/view` — compile & serve a Kept App for `<ViewFrame>`
 * - `DELETE /apps/_api/kept/:slug` — move a Kept App to Trash
 * - `GET /apps/_api/agent/:key/:slug/view` — fetch, compile & proxy photos for an agent-owned App
 * - `POST /apps/_api/compile` — compile an inline Sky Chat `render_view` payload for `<ViewFrame>`
 */
export function createViewsRoutes({ apps, trashDir, agents, datasets }: ViewsRoutesOptions) {
  const app = new Hono()

  app.get('/', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const owner = c.req.query('owner')?.trim() || undefined
    const kept = (await apps.list(owner)).map((item): SkyAppSummary => ({ ...item, origin: 'kept' }))
    const agentItems: SkyAppSummary[] = []

    if (agents && !agents.identity()) {
      const { agents: roster } = await agents.list().catch(() => ({ agents: [] }))
      const targets = roster.filter(
        (entry) => (entry.status === 'running' || entry.status === 'degraded') && (!owner || entry.key === owner),
      )
      await Promise.all(
        targets.map(async (entry) => {
          const list = await agentApps(agents, entry.key).catch(() => null)
          if (!list) return
          for (const item of list.apps) {
            agentItems.push({
              ...item,
              ownerKey: entry.key,
              ownerName: entry.name,
              origin: 'agent',
            })
          }
        }),
      )
    }

    const merged = [...agentItems, ...kept].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return c.json({ items: merged })
  })

  app.post(
    '/kept',
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ message: 'App payload exceeds 128 KB.' }, 413),
    }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can save apps.' }, 403)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Save apps from Sky.' }, 403)
      const parsed = SkyAppInput.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ message: 'Check the app title and code before saving.' }, 400)
      try {
        const saved = await apps.save(parsed.data)
        const { code: _c, data: _d, photos: _p, dataset: _dataset, ...summary } = saved
        return c.json({ app: { ...summary, origin: 'kept' } }, 201)
      } catch (error) {
        return c.json({ message: error instanceof Error ? error.message : 'Could not save app.' }, 422)
      }
    },
  )

  app.get('/kept/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const record = await apps.get(slug.data)
    if (!record) return c.json({ message: 'App not found.' }, 404)
    const { code: _c, data: _d, photos: _p, dataset: _dataset, ...summary } = record
    return c.json({ app: { ...summary, origin: 'kept' } })
  })

  app.get('/kept/:slug/view', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const record = await apps.get(slug.data)
    if (!record) return c.json({ message: 'App not found.' }, 404)
    const resolvePhoto =
      record.ownerKey && agents?.workspace
        ? (folder: string, photoPath: string) => agents.workspace!.reportPhoto(record.ownerKey!, folder, photoPath)
        : undefined
    const compiled = await compileAppPayload(
      record,
      resolvePhoto,
      datasets && !agents?.identity() && !record.ownerKey ? (query) => datasets.read(query) : undefined,
    )
    if (!compiled.ok) return c.json({ message: compiled.error }, 422)
    return c.json(compiled.payload)
  })

  app.delete('/kept/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can remove apps.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Remove apps from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const removed = await apps.remove(slug.data, (filePath) => trashFile(filePath, trashDir))
    if (!removed) return c.json({ message: 'App not found.' }, 404)
    return c.json({ removed: true, slug: slug.data })
  })

  app.get('/agent/:key/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!agents || agents.identity()) return c.json({ message: 'App not found.' }, 404)
    const key = c.req.param('key')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const detail = await agentApp(agents, key, slug.data).catch(() => null)
    if (!detail) return c.json({ message: 'App not found.' }, 404)
    const { code: _c, data: _d, photos: _p, dataset: _dataset, ...summary } = detail.app
    return c.json({ app: { ...summary, ownerKey: key, origin: 'agent' } })
  })

  app.get('/agent/:key/:slug/view', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    if (!agents || agents.identity()) return c.json({ message: 'App not found.' }, 404)
    const key = c.req.param('key')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    // Bind before contacting the guest. A replacement VM cannot inherit this request.
    const registration = agents.broker
      ? await agents.withAgent(key, async (record) => record.registration).catch(() => null)
      : null
    const detail = await agentApp(agents, key, slug.data).catch(() => null)
    if (!detail) return c.json({ message: 'App not found.' }, 404)
    const resolvePhoto = agents.workspace
      ? (folder: string, photoPath: string) => agents.workspace!.reportPhoto(key, folder, photoPath)
      : undefined
    const compiled = await compileAppPayload(
      detail.app,
      resolvePhoto,
      registration && agents.broker ? (query) => agents.broker!.datasetView(key, registration, query) : undefined,
    )
    if (!compiled.ok) return c.json({ message: compiled.error }, 422)
    return c.json(compiled.payload)
  })

  app.post(
    '/compile',
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ message: 'View payload exceeds 128 KB.' }, 413),
    }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      c.header('X-Content-Type-Options', 'nosniff')
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Compile views from Sky.' }, 403)
      const parsed = z
        .strictObject({
          title: AssignmentView.shape.title,
          code: AssignmentView.shape.code,
          data: AssignmentView.shape.data,
        })
        .safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ message: 'Invalid view payload.' }, 400)
      const compiled = await compileAppPayload({
        title: parsed.data.title ?? 'Interactive View',
        code: parsed.data.code,
        data: parsed.data.data,
      })
      if (!compiled.ok) return c.json({ message: compiled.error }, 422)
      return c.json(compiled.payload)
    },
  )

  return app
}
