import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { hold } from '../../activity.ts'
import { answerReply } from '../day/replies.ts'
import { type WaitingHost, WaitingError } from './host.ts'
import { SETTLE_WAYS } from './types.ts'

const Id = z.string().min(1).max(400)
const Settle = z.object({ id: Id, version: z.string().min(1).max(64), how: z.enum(SETTLE_WAYS) })
const Back = z.object({ id: Id })

/** Waiting On's own data, and the notes the owner sends from it. */
export function createWaitingRoutes(
  host: WaitingHost,
  /** An agent's own notebook has nobody who owes its owner, and one can become an agent's while it runs. */
  { available = () => true }: { available?: () => boolean } = {},
): Hono {
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (!available()) return c.json({ message: 'Not found.' }, 404)
    if (c.req.method !== 'POST') return next()
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ message: 'Open Waiting On in Sky to make this change.' }, 403)
    if (!c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ message: 'Expected a JSON request.' }, 415)
    const release = hold('saving in Waiting On')
    try {
      await next()
    } finally {
      release()
    }
  })
  app.onError((error, c) =>
    c.json(
      { message: error instanceof z.ZodError ? 'Reload Waiting On and try again.' : error.message },
      error instanceof WaitingError
        ? error.status
        : error instanceof z.ZodError || error instanceof SyntaxError
          ? 400
          : 500,
    ),
  )
  app.get('/report', async (c) => c.json(await host.report({ look: c.req.query('look') === '1' })))
  app.post('/check', async (c) => c.json(await host.check()))
  app.post('/settle', async (c) => {
    const { id, version, how } = Settle.parse(await c.req.json())
    return c.json(await host.settle(id, version, how))
  })
  app.post('/back', async (c) => c.json(await host.bringBack(Back.parse(await c.req.json()).id)))
  app.post('/nudge', bodyLimit({ maxSize: 256 * 1024 }), (c) => answerReply(c, host.nudge))
  return app
}
