import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { stream } from 'hono/streaming'
import { z } from 'zod'
import { hold } from '../../activity.ts'

export function ownerJson(c: Context) {
  const origin = c.req.header('origin')
  const site = c.req.header('sec-fetch-site')
  return (
    c.req.header('content-type')?.split(';')[0]?.trim() === 'application/json' &&
    (!origin || origin === new URL(c.req.url).origin) &&
    (!site || site === 'same-origin')
  )
}

/** One callback listener per Mac. An interrupted browser flow cannot grant a VM anything. */
export function codexRoutes(ownerOnly: MiddlewareHandler) {
  const app = new Hono()
  let busy = false
  app.post('/login-status', ownerOnly, async (c) => {
    const { codexSignedIn } = await import('#lib/agents/inference/codexLogin.ts')
    c.header('Cache-Control', 'no-store')
    return c.json({ signedIn: await codexSignedIn(c.req.raw.signal) })
  })
  app.post('/connect', ownerOnly, async (c) => {
    if (!ownerJson(c)) return c.json({ message: 'Connect Codex from the owner’s Sky.' }, 403)
    const options = z
      .strictObject({ reauthorize: z.boolean().optional() })
      .safeParse(await c.req.json().catch(() => null))
    if (!options.success) return c.json({ message: 'Choose Connect Codex again in Sky.' }, 400)
    const { connectCodex, CodexLoginError } = await import('#lib/agents/inference/codexLogin.ts')
    if (busy)
      return c.json({ message: 'A Codex connection is already in progress. Finish it on the Mac, then retry.' }, 409)
    busy = true
    c.header('Content-Type', 'application/x-ndjson')
    c.header('Cache-Control', 'private, no-store, no-transform')
    c.header('X-Accel-Buffering', 'no')
    return stream(c, async (out) => {
      const release = hold('Codex sign-in')
      const canceled = new AbortController()
      const timeout = AbortSignal.timeout(10 * 60_000)
      const signal = AbortSignal.any([c.req.raw.signal, canceled.signal, timeout])
      out.onAbort(() => canceled.abort())
      try {
        await connectCodex(signal, (step) => void out.writeln(JSON.stringify({ step })), options.data.reauthorize)
        signal.throwIfAborted()
        await out.writeln(JSON.stringify({ step: 'ready' }))
      } catch (error) {
        const message = timeout.aborted
          ? 'Codex sign-in timed out. Try connecting again and finish in the browser on the Mac.'
          : error instanceof CodexLoginError
            ? error.message
            : 'Could not connect Codex. Check the Mac’s network and Codex installation, then retry.'
        await out.writeln(JSON.stringify({ step: 'failed', message }))
      } finally {
        busy = false
        release()
      }
    })
  })
  return app
}
