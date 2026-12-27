import { Hono } from 'hono'
import { z } from 'zod'
import { hold } from '../../activity.ts'
import { type NeedsYouHost, NeedsYouError } from './host.ts'
import { ASIDE_REASONS } from './types.ts'

const Id = z.string().min(1).max(4200)
const Aside = z.object({
  id: Id,
  seen: z
    .array(z.object({ id: Id, version: z.string().max(512) }))
    .min(1)
    .max(200),
  how: z.enum(ASIDE_REASONS),
})
const Back = z.object({ id: Id })

/** Needs You's own data. Replies, decisions and agents' work are settled through the routes they already have. */
export function createNeedsYouRoutes(
  host: NeedsYouHost,
  /** An agent's own notebook has no owner waiting on it, and one can become an agent's while it runs. */
  { available = () => true }: { available?: () => boolean } = {},
): Hono {
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (!available()) return c.json({ message: 'Not found.' }, 404)
    if (c.req.method !== 'POST') return next()
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ message: 'Open Needs You in Sky to make this change.' }, 403)
    if (!c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ message: 'Expected a JSON request.' }, 415)
    const release = hold('saving in Needs You')
    try {
      await next()
    } finally {
      release()
    }
  })
  app.onError((error, c) =>
    c.json(
      { message: error instanceof z.ZodError ? 'Reload Needs You and try again.' : error.message },
      error instanceof NeedsYouError
        ? error.status
        : error instanceof z.ZodError || error instanceof SyntaxError
          ? 400
          : 500,
    ),
  )
  app.get('/report', async (c) => c.json(await host.report({ look: c.req.query('look') === '1' })))
  app.get('/agent-history', async (c) =>
    c.json(await host.agentHistory(Id.parse(c.req.query('key')), Id.parse(c.req.query('registration')))),
  )
  app.post('/check', async (c) => c.json(await host.check()))
  app.post('/aside', async (c) => {
    const { id, seen, how } = Aside.parse(await c.req.json())
    return c.json(await host.setAside(id, seen, how))
  })
  app.post('/back', async (c) => c.json(await host.bringBack(Back.parse(await c.req.json()).id)))
  return app
}
