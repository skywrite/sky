import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { agentKey } from '#lib/agents/types.ts'
import { DesktopError } from '#lib/coding/desktop.ts'
import { discussionKey } from '#lib/involvement/discussion.ts'
import { reviewAction, ReviewError } from '#lib/involvement/owner.ts'
import { receipt, version } from '#lib/involvement/protocol.ts'
import { ReviewUnavailable } from '#lib/involvement/replies.ts'
import { hold } from '../../activity.ts'
import { isLocalRequest } from '../localRequest.ts'

const command = z.strictObject({ registration: z.string().min(1).max(128), input: reviewAction })

export function requestRoutes(host: AgentsHost, ownerOnly: MiddlewareHandler) {
  const app = new Hono()
  const guard: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    if (c.req.method === 'POST') {
      const origin = c.req.header('Origin')
      if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
        return c.json({ message: 'Open the request in your Sky to respond.' }, 403)
      if (!c.req.header('Content-Type')?.startsWith('application/json'))
        return c.json({ message: 'Expected a JSON request.' }, 415)
    }
    return next()
  }
  app.use('/:key/requests', guard)
  app.use('/:key/requests/:version', guard)
  // No guest request may select a host path, run a command or open a terminal.
  app.on(['GET', 'POST'], '/_self/requests', async (c) => {
    const identity = host.identity()
    if (!identity || !host.requests) return c.notFound()
    const agent = identity.folder ?? agentKey(identity.name)
    if (c.req.method === 'GET') return c.json({ protocol: 1, agent, versions: await host.requests.pending() })
    const answer = receipt.safeParse(await c.req.json().catch(() => null))
    if (!answer.success || !(await host.requests.receive(answer.data)))
      return c.json({ message: 'This proposal has changed.' }, 409)
    return c.json({ protocol: 1, agent, received: answer.data.version })
  })
  app.get('/_self/requests/:version', async (c) => {
    const identity = host.identity()
    if (!identity || !host.requests) return c.notFound()
    const key = version.safeParse(c.req.param('version'))
    if (!key.success) return c.notFound()
    const item = await host.requests.read(key.data)
    if (!item) return c.notFound()
    return c.json({ protocol: 1, agent: identity.folder ?? agentKey(identity.name), item })
  })
  app.post('/_self/requests/:version', async (c) => {
    const identity = host.identity()
    if (!identity || !host.requests?.discuss) return c.notFound()
    const input = discussionKey.safeParse(await c.req.json().catch(() => null))
    if (!input.success || input.data.version !== c.req.param('version'))
      return c.json({ message: 'Check the review reference.' }, 400)
    try {
      const reply = await host.requests.discuss(input.data.version, input.data.id)
      return c.json({ protocol: 1, agent: identity.folder ?? agentKey(identity.name), ...input.data, reply })
    } catch (error) {
      if (error instanceof ReviewUnavailable) return c.json({ message: error.message }, 503)
      return c.json({ message: 'The agent could not find this open review.' }, 409)
    }
  })
  app.on(['GET', 'POST'], '/:key/requests/:version', ownerOnly, async (c) => {
    const key = c.req.param('key')
    const id = version.safeParse(c.req.param('version'))
    const requests = host.involvement
    if (!requests || !id.success) return c.notFound()
    const local = isLocalRequest({ url: c.req.url, method: c.req.method }) && !c.req.header('Tailscale-User-Login')
    const post = c.req.method === 'POST'
    const parsed = post ? command.safeParse(await c.req.json().catch(() => null)) : undefined
    if (parsed && !parsed.success) return c.json({ message: 'Reopen the proposal and check your response.' }, 400)
    const action = parsed?.data
    if (
      action &&
      action.input.action !== 'decide' &&
      (!local ||
        c.req.header('Origin') !== new URL(c.req.url).origin ||
        c.req.header('Sec-Fetch-Site') !== 'same-origin')
    )
      return c.json({ message: 'Open this proposal in Sky on the Mac running Herdr.' }, 403)
    const release = hold('reviewing an agent request')
    try {
      return await host.withAgent(key, async (agent) => {
        if (!action && c.req.query('discussion') === '1') {
          const { seen, discussion } = await requests.progress(agent, id.data)
          return c.json({ registration: agent.registration, seen, problem: discussion?.problem })
        }
        if (!action)
          return c.json({ registration: agent.registration, ...(await requests.details(agent, id.data, local)) })
        if (action.registration !== agent.registration)
          throw new AgentError('The agent has changed. Reopen the request.')
        return c.json(await requests.act(agent, id.data, action.input))
      })
    } catch (error) {
      if (error instanceof ReviewError || error instanceof DesktopError) return c.json({ message: error.message }, 409)
      throw error
    } finally {
      release()
    }
  })
  return app
}
