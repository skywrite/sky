import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { answer, contact, handoff, type BrowserHandoff } from '#lib/agents/browserHandoff.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { agentKey, selfKey, type AgentSummary } from '#lib/agents/types.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { readReport } from './bridge.ts'
import { ownerJson } from './codex.ts'

const list = z.strictObject({ agent: z.string(), items: z.array(handoff).max(8) })
const receipt = z.strictObject({ agent: z.string(), id: z.uuid(), delivered: z.literal(true) })
const response = z.strictObject({ id: z.uuid(), answer })
const ownerResponse = response.extend({ registration: z.string().min(1).max(128) })
const path = '/' + selfKey + '/browser-handoffs'
const endpoint = (port: number) => 'http://127.0.0.1:' + port + '/agents/_api' + path

/** Only the live VM can advertise a waiting tab. Never put a handoff in the cached work report. */
export async function liveHandoffs(agent: AgentSummary): Promise<BrowserHandoff[]> {
  if (!agent.port || (agent.status !== 'running' && agent.status !== 'degraded')) return []
  try {
    const res = await fetch(endpoint(agent.port), { redirect: 'error', signal: AbortSignal.timeout(1000) })
    return (await readReport(res, agent.key, list, 12_000)).items
  } catch {
    return []
  }
}

interface Pending {
  request: BrowserHandoff
  token: string
  expires: number
  offer?: { answer?: z.infer<typeof answer>; finish: (ok: boolean) => void }
}

/** Private Playwright processes renew their own lease. Losing a process or restarting closes its request. */
export function browserHandoffRoutes(host: AgentsHost, ownerOnly: MiddlewareHandler, now = epochMillisecondsNow) {
  const app = new Hono()
  const pending = new Map<string, Pending>()
  const small = bodyLimit({ maxSize: 2048 })
  const gone = { message: 'This browser step is no longer available. Check the current request in Needs You.' }
  function close(id: string, delivered = false) {
    const item = pending.get(id)
    pending.delete(id)
    item?.offer?.finish(delivered)
  }
  const guestOnly: MiddlewareHandler = async (c, next) => {
    if (!host.identity() || c.req.header('origin') || c.req.header('sec-fetch-site')) return c.notFound()
    c.header('Cache-Control', 'no-store')
    for (const [id, item] of pending) if (item.expires <= now()) close(id)
    await next()
  }
  const key = () => {
    const identity = host.identity()!
    return identity.folder ?? agentKey(identity.name)
  }
  app.post(path + '/session', guestOnly, small, async (c) => {
    if (!ownerJson(c)) return c.notFound()
    const parsed = contact.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json(gone, 400)
    const cmd = parsed.data
    const expires = now() + 5000
    if (cmd.op === 'open') {
      if (pending.size >= 8) return c.json(gone, 409)
      // Only the waiting process gets the token. The public id cannot poll for an answer.
      const id = crypto.randomUUID()
      const token = crypto.randomUUID()
      pending.set(id, { token, request: { ...cmd.target, id, at: now() }, expires })
      return c.json({ id, token })
    }
    const item = pending.get(cmd.id)
    if (!item || cmd.token !== item.token) return c.json(gone, 409)
    if (cmd.op === 'close') {
      close(cmd.id, cmd.delivered && !!item.offer && !item.offer.answer)
      return c.json({ closed: true })
    }
    item.expires = expires
    const reply = item.offer?.answer
    if (item.offer) delete item.offer.answer
    return c.json({ answer: reply })
  })
  app.get(path, guestOnly, (c) =>
    c.json({
      agent: key(),
      items: [...pending.values()].filter((item) => !item.offer).map((item) => item.request),
    }),
  )
  app.post(path, guestOnly, small, async (c) => {
    if (!ownerJson(c)) return c.notFound()
    const parsed = response.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json(gone, 400)
    const { id, answer } = parsed.data
    const item = pending.get(id)
    if (!item || item.offer || (answer.action !== 'stop' && !!item.request.field !== (answer.action === 'enter')))
      return c.json(gone, 409)
    // Take once. A browser acknowledgement means only that the step reached that tab.
    const delivered = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => close(id), 5000)
      item.offer = {
        answer,
        finish: (ok) => {
          clearTimeout(timer)
          resolve(ok)
        },
      }
    })
    return delivered ? c.json({ agent: key(), id, delivered }) : c.json(gone, 409)
  })
  app.post('/:key/browser-handoffs', ownerOnly, small, async (c) => {
    if (!ownerJson(c)) return c.json(gone, 403)
    const parsed = ownerResponse.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json(gone, 400)
    const { registration, ...reply } = parsed.data
    const agent = c.req.param('key')
    try {
      const port = await host.assignmentPort(agent, registration)
      const res = await fetch(endpoint(port), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reply),
        redirect: 'error',
        signal: AbortSignal.timeout(6500),
      })
      const result = await readReport(res, agent, receipt, 1024)
      if (result.id === reply.id) return c.json({ delivered: true })
    } catch {
      // Never relay guest-provided errors or retry a possibly consumed code.
    }
    return c.json({ message: 'Sky couldn’t confirm delivery to this tab. Check its status before trying again.' }, 409)
  })
  return app
}
