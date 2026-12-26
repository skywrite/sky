import { Hono } from 'hono'
import { z } from 'zod'
import { DesktopError, reviewDefaults, type CodingDesktop } from '#lib/coding/desktop.ts'
import { isLocalRequest } from '../localRequest.ts'

export type CodingSettingsHost = Pick<CodingDesktop, 'options' | 'saveDefaults'>
const update = z.strictObject({ defaults: reviewDefaults.nullable() })

export function createCodingHarnessRoutes(desktop?: CodingSettingsHost) {
  const app = new Hono()
  app.on(['GET', 'POST'], '/', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const { url, method } = c.req
    const origin = c.req.header('Origin')
    const site = c.req.header('Sec-Fetch-Site')
    if (
      !isLocalRequest({ url, method, origin, site }) ||
      c.req.header('Tailscale-User-Login') ||
      (method === 'POST' && (origin !== new URL(url).origin || site !== 'same-origin'))
    )
      return c.json(
        { message: 'Open Settings on the Mac running Sky to choose a coding harness and Herdr Space.' },
        403,
      )
    if (!desktop)
      return c.json({ message: 'Open Settings on the owner’s Mac to configure reviews in Herdr Desktop.' }, 503)
    try {
      if (method === 'GET') return c.json(await desktop.options())
      if (!c.req.header('Content-Type')?.startsWith('application/json'))
        return c.json({ message: 'Expected a JSON request.' }, 415)
      const input = update.safeParse(await c.req.json().catch(() => null))
      if (!input.success) return c.json({ message: 'Check the coding harness and Herdr Space and try again.' }, 400)
      return c.json(await desktop.saveDefaults(input.data.defaults))
    } catch (error) {
      if (error instanceof DesktopError) return c.json({ message: error.message }, 409)
      const action = method === 'GET' ? 'load' : 'save'
      return c.json(
        { message: `Sky couldn’t ${action} review defaults on this Mac. Check access to ~/.sky/coding and retry.` },
        500,
      )
    }
  })
  return app
}
