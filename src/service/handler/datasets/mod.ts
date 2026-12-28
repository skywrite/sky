import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { AgentsHost } from '#lib/agents/host.ts'
import {
  datasetAction,
  datasetId,
  policyEdit,
  DatasetError,
  datasetMessage,
  type DatasetStore,
} from '#lib/datasets/mod.ts'

export function createDatasetRoutes(store: DatasetStore, agents?: AgentsHost) {
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Use dataset tools through the agent broker.' }, 403)
    const origin = c.req.header('origin')
    if (
      (origin && origin !== new URL(c.req.url).origin) ||
      c.req.header('sec-fetch-site') === 'cross-site' ||
      (c.req.method === 'POST' && !c.req.header('content-type')?.startsWith('application/json'))
    )
      return c.json({ message: 'Open Datasets in Sky to make this request.' }, 403)
    return next()
  })
  app.use(
    '*',
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: (c) => c.json({ message: 'Choose a smaller upload or link a CSV in the notebook.' }, 413),
    }),
  )
  app.onError((e, c) =>
    c.json(
      { message: datasetMessage(e) },
      e instanceof DatasetError ? e.status : e instanceof z.ZodError || e instanceof SyntaxError ? 400 : 500,
    ),
  )
  app.get('/', async (c) => {
    const catalog = await store.catalog()
    const roster = await agents?.list().catch(() => {
      catalog.warnings.push('Could not load agents. Refresh Datasets to try again.')
      return null
    })
    return c.json({
      ...catalog,
      agents: roster?.agents.map(({ key, name, registration }) => ({ key, name, registration })) ?? [],
    })
  })
  app.get('/files', async (c) => c.json(await store.notebookCsvs()))
  app.post('/execute', async (c) => c.json(await store.execute(datasetAction.parse(await c.req.json()))))
  app.post('/import', async (c) => c.json(await store.importCsv(await c.req.json()), 201))
  app.post('/undo', async (c) => {
    const { id, changeId } = z.strictObject({ id: datasetId, changeId: z.uuid() }).parse(await c.req.json())
    await store.undo(id, changeId)
    return c.json({ ok: true })
  })
  app.post('/access', async (c) => {
    const input = policyEdit.parse(await c.req.json())
    const agent = input.agent
    if (agent) {
      if (!agents) throw new DatasetError('Agents are unavailable.', 403)
      await agents.withAgent(agent.key, async (record) => {
        if (record.registration !== agent.registration)
          throw new DatasetError('That agent changed. Refresh and select the current agent.', 409)
        await store.editAccess(input)
      })
    } else await store.editAccess(input)
    return c.json({ ok: true })
  })
  return app
}
