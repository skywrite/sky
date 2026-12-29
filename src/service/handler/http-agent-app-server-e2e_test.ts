import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '@hono/node-server'
import { guestAppServers } from '#lib/agents/appServers.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import type { AssignmentHost } from '#lib/agents/work/handoff.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'
import { createAppGateway } from './views/appGateway.ts'

const service = String.raw`
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
let count = existsSync('count') ? Number(readFileSync('count')) : 0
Bun.serve({
  port: Number(process.env.PORT), hostname: process.env.HOST,
  async fetch(request, server) {
    const url = new URL(request.url)
    if (url.pathname === '/socket' && server.upgrade(request)) return
    if (url.pathname === '/events') {
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('data: ready\n\n')) },
      }), { headers: {'content-type': 'text/event-stream'} })
    }
    if (url.pathname === '/add' && request.method === 'POST') {
      count += (await request.json()).increment
      writeFileSync('count', String(count))
      return Response.json({count, param: url.searchParams.get('x')})
    }
    if (url.pathname === '/headers') return Response.json(Object.fromEntries(request.headers), {
      headers: { 'set-cookie': 'test=bad', 'access-control-allow-origin': '*', 'refresh': '0; url=/' }
    })
    if (url.pathname === '/redirect') return Response.redirect('https://example.com')
    if (url.pathname === '/client.js') return new Response(readFileSync('client.js'), {headers:{'content-type':'text/javascript'}})
    if (url.pathname === '/count') return new Response(String(count))
    return new Response('<button>Add</button><output></output><span></span><strong></strong><script type="module" src="./client.js"></script>',{headers:{'content-type':'text/html'}})
  },
  websocket: { message(socket, data) { socket.send(data) } },
})`
const client = `
const output = document.querySelector('output')
document.querySelector('button').onclick = async () => {
  const response = await fetch('./add?x=a%2Fb', {method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({increment:1})})
  const data = await response.json()
  output.textContent = data.param + ' ' + data.count
}
const events = new EventSource('./events')
events.onmessage = event => {
  document.querySelector('span').textContent = event.data
  events.close()
}
const ws = new WebSocket(new URL('./socket',location.href).href.replace(/^http/,'ws'))
ws.onopen = () => ws.send('connected')
ws.onmessage = event => { document.querySelector('strong').textContent = event.data }
`

test(
  { name: 'A VM app serves its own UI, data, events and sockets through the owner’s sandbox', timeout: 60_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'sky-agent-app-'))
    const registration = join(root, 'app-servers', 'counter.json')
    const dir = join(root, 'app-servers', 'counter')
    const notes = join(root, 'notes')
    await mkdir(notes)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'server.ts'), service)
    await writeFile(join(dir, 'client.js'), client)
    const servers = guestAppServers(root)
    await servers.start()
    const guestHost = { identity: () => ({ folder: 'atlas', name: 'Atlas' }) } as unknown as AgentsHost
    const bridge = createAppGateway(guestHost, servers)
    const guest = createTestHttpApp([notes], {
      agents: guestHost,
      appGateway: bridge,
      assignments: { store: { stateDir: join(root, 'work') } } as AssignmentHost,
    })
    const vm = serve({ fetch: guest.fetch, port: 0, hostname: '127.0.0.1' })
    vm.on('upgrade', bridge.upgrade)
    const port = (vm.address() as { port: number }).port
    const agent: AgentSummary = {
      ...pressRelations,
      key: 'atlas',
      name: 'Atlas',
      role: 'Sample agent',
      registration: 'atlas-v1',
      revision: 1,
      port,
      timezone: 'UTC',
      status: 'running',
      message: 'Running',
    }
    const host = {
      identity: () => undefined,
      requireOwner: () => {},
      list: async () => ({ agents: [agent], available: true }),
      withAgent: async (_key: string, fn: (agent: AgentSummary) => Promise<unknown>) => fn(agent),
      assignmentPort: async () => {
        if (agent.status === 'stopped') throw new Error('Unavailable')
        return port
      },
      portrait: async () => null,
    } as unknown as AgentsHost
    const gateway = createAppGateway(host)
    const app = createTestHttpApp([notes], { agents: host, appGateway: gateway })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    server.on('upgrade', gateway.upgrade)
    const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
    const api = origin + '/apps/_api/agent/atlas/counter'
    const url = origin + '/agents/atlas/apps/counter'
    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    try {
      await writeFile(registration, JSON.stringify({ title: 'Counter', command: [process.execPath, 'server.ts'] }))
      for (let i = 0; i < 100 && (await servers.get('counter'))?.server !== 'running'; i++) await delay(50)
      if ((await servers.get('counter'))?.server !== 'running')
        throw new Error(await readFile(join(dir, 'server.log'), 'utf8'))
      const summary = await (await fetch(api)).json()
      if (!summary.frame) throw new Error(JSON.stringify(summary))
      const frame = origin + summary.frame
      const probe = await fetch(frame + 'headers', {
        headers: { Cookie: 'hidden', Authorization: 'hidden', Origin: 'null' },
      })
      const received = await probe.json()
      assert({
        given: 'a hosted app and a private, credentialed browser request',
        should: 'expose only the scoped frame, isolate both sets of headers and refuse redirects',
        actual: [
          summary.app.server,
          received.cookie,
          received.authorization,
          received['x-sky-app-bridge'],
          probe.headers.get('set-cookie'),
          probe.headers.get('refresh'),
          probe.headers.get('access-control-allow-origin'),
          (await fetch(frame + 'redirect')).status,
          (await fetch(frame, { headers: { Origin: 'https://example.com' } })).status,
        ],
        expected: ['running', undefined, undefined, undefined, null, null, 'null', 502, 503],
      })
      browser = await launchSharedBrowser()
      const page = await browser.newPage()
      page.setDefaultTimeout(12000)
      await page.goto(url)
      const view = page.frameLocator('.sky-hosted-app')
      await view.getByRole('button', { name: 'Add' }).click()
      await view.getByText('a/b 1').waitFor()
      await view.getByText('ready').waitFor()
      await view.getByText('connected').waitFor()
      const isolated = await view.locator('output').evaluate(async (_node, origin) => {
        let parentBlocked = false,
          apiBlocked = false
        try {
          void window.parent.document.title
        } catch {
          parentBlocked = true
        }
        try {
          await fetch(origin + '/apps/_api')
        } catch {
          apiBlocked = true
        }
        return [self.origin, parentBlocked, apiBlocked]
      }, origin)
      const title = await page.title()
      await page.locator('.sky-app-back').click()
      await page.getByText('Counter', { exact: true }).waitFor()
      const shelf = await page.title()
      await page.goBack()
      await view.getByText('connected').waitFor()
      const back = await page.title()
      await page.goForward()
      await page.getByText('Counter', { exact: true }).waitFor()
      assert({
        given: 'an open app and navigation to its shelf and back',
        should: 'stay isolated, execute the action in the guest and keep contextual titles',
        actual: [isolated, await readFile(join(dir, 'count'), 'utf8'), title, shelf, back, await page.title()],
        expected: [
          ['null', true, true],
          '1',
          'sky · Counter · Atlas · Agents',
          'sky · Apps · Atlas · Agents',
          'sky · Counter · Atlas · Agents',
          'sky · Apps · Atlas · Agents',
        ],
      })
      agent.status = 'stopped'
      await page.goto(url)
      await page.getByText(/It will reconnect here/).waitFor()
      const offline = await (await fetch(api)).json()
      agent.status = 'running'
      await view.getByText('connected').waitFor()
      const healthy = await fetch(frame.slice(0, -1), { method: 'HEAD' })
      await writeFile(
        registration,
        JSON.stringify({ title: 'Scoreboard', version: '2', command: [process.execPath, 'server.ts'] }),
      )
      await servers.get('counter')
      await page.getByRole('heading', { name: 'Scoreboard' }).waitFor()
      await view.getByText('connected').waitFor()
      await view.getByRole('button', { name: 'Add' }).click()
      await view.getByText('a/b 2').waitFor()
      const next = await (await fetch(api)).json()
      assert({
        given: 'a replacement server at the same app URL',
        should: 'connect the open page to the replacement, keep its files and expire the prior frame',
        actual: [
          healthy.status,
          (await fetch(frame + 'count')).status,
          await page.title(),
          await readFile(join(dir, 'count'), 'utf8'),
        ],
        expected: [204, 503, 'sky · Scoreboard · Atlas · Agents', '2'],
      })
      agent.registration = 'atlas-v2'
      assert({
        given: 'a stopped VM, then a different registration on the same port',
        should: 'cache only the listing offline and reject requests through the old session',
        actual: [offline.app.offline, offline.frame, (await fetch(origin + next.frame + 'count')).status],
        expected: [true, undefined, 503],
      })
    } finally {
      await browser?.close()
      gateway.close()
      bridge.close()
      for (const instance of [server, vm]) {
        if ('closeAllConnections' in instance) instance.closeAllConnections()
        instance.close()
      }
      await rm(root, { recursive: true, force: true })
    }
  },
)
