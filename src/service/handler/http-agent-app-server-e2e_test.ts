import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '@hono/node-server'
import { guestAppServers } from '#lib/agents/appServers.ts'
import { acknowledgeAppWakes, pendingAppWakes } from '#lib/agents/appWake.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { fillPayment, fillShipping } from '#lib/agents/payments.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { appBuilder } from '#lib/agents/work/appBuilder.ts'
import { agentWorkspace } from '#lib/agents/work/assignmentWorkspace.ts'
import type { AssignmentHost } from '#lib/agents/work/handoff.ts'
import { previewServer } from '#lib/agents/work/previewServer.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { assert, test } from '#test'
import { appCardFixture, cardScope, exampleCard } from '#test/appCardFixture.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'
import { createAppGateway } from './views/appGateway.ts'

const service = String.raw`
import { readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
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
    if (url.pathname === '/review') {
      const workspace = process.env.SKY_APP_WORKSPACE
      if (request.method === 'POST') {
        writeFileSync(workspace + '/counter-pending.md', 'Check total ' + count)
        const marker = process.env.SKY_APP_WAKE
        writeFileSync(marker + '.tmp', crypto.randomUUID())
        renameSync(marker + '.tmp', marker)
      }
      const result = workspace + '/result'
      return new Response(existsSync(result) ? readFileSync(result) : 'Pending')
    }
    if (url.pathname === '/payments') {
      const { payments, fillShipping } = await import(process.env.SKY_APP_PAYMENTS)
      return Response.json([process.env.SKY_APP_SLUG, typeof payments.requestCard, typeof payments.status, typeof payments.shippingDetails, typeof fillShipping])
    }
    if (url.pathname === '/headers') return Response.json(Object.fromEntries(request.headers), {
      headers: { 'set-cookie': 'test=bad', 'access-control-allow-origin': '*', 'refresh': '0; url=/' }
    })
    if (url.pathname === '/redirect') return Response.redirect('https://example.com')
    if (url.pathname === '/client.js') return new Response(readFileSync('client.js'), {headers:{'content-type':'text/javascript'}})
    if (url.pathname === '/count') return new Response(String(count))
    return new Response('<button>Add</button><output></output><button id="review">Check total</button><span></span><strong></strong><script type="module" src="./client.js"></script>',{headers:{'content-type':'text/html'}})
  },
  websocket: { message(socket, data) { socket.send(data) } },
})`
const client = `
const output = document.querySelector('output')
const focus = () => {output.textContent = new URLSearchParams(location.hash.slice(1)).get('focus') || 'No focus'}
focus()
addEventListener('hashchange',focus)
document.querySelector('button').onclick = async () => {
  const response = await fetch('./add?x=a%2Fb', {method:'POST',headers:{'Content-Type':'application/json'},body: JSON.stringify({increment:1})})
  const data = await response.json()
  output.textContent = data.param + ' ' + data.count
}
document.querySelector('#review').onclick = async () => {
  output.textContent = await (await fetch('./review', {method:'POST'})).text()
  while (output.textContent === 'Pending') {
    await new Promise(resolve => setTimeout(resolve, 100))
    output.textContent = await (await fetch('./review')).text()
  }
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

test({ name: 'A harness can preview and publish a live app without a Work record', timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-server-build-'))
  const workspace = agentWorkspace(root)
  const apps = createAppsStore(join(root, 'apps'))
  const builder = appBuilder(apps, { key: 'atlas', name: 'Atlas' }, workspace)
  const request = { slug: 'queue', brief: 'Review one entry at a time.', checks: 'Skip an entry and reload.' }
  await workspace.request({ op: 'write', path: 'cursor', content: '7' })
  const servers = guestAppServers(root)
  try {
    await servers.start()
    const reviewed = await builder.build(request, async (mission) => {
      const { output, preview } = JSON.parse(mission.context!)
      if (!preview.includes('previewServer.ts')) throw new Error('Missing server preview.')
      const folder = join(workspace.directory, output)
      await mkdir(folder)
      await writeFile(join(folder, 'app.json'), JSON.stringify({ title: 'Queue', files: ['server.ts', 'client.js'] }))
      await writeFile(
        join(folder, 'server.ts'),
        `
        import { readFileSync, writeFileSync } from 'node:fs'
        const file = process.env.SKY_APP_WORKSPACE + '/cursor'
        Bun.serve({hostname: process.env.HOST, port: Number(process.env.PORT), fetch(req) {
          if (new URL(req.url).pathname === '/client.js') return new Response(Bun.file(import.meta.dir + '/client.js'))
          const index = Number(readFileSync(file, 'utf8'))
          if (new URL(req.url).pathname === '/cursor') return Response.json(index)
          if (req.method === 'POST') {
            writeFileSync(file, String(index + 1))
            return Response.json(index + 1)
          }
          return new Response('<button>Skip</button><output>Item ' + index + '</output><script src="./client.js"></script>',
            { headers: { 'Content-Type': 'text/html' } })
        } })
      `,
      )
      await writeFile(
        join(folder, 'client.js'),
        `
        document.querySelector('button').onclick = async () => {
          document.querySelector('output').textContent = 'Item ' + await (await fetch('./skip', {method:'POST'})).json()
        }
        setInterval(async () => {
          document.querySelector('output').textContent = 'Item ' + await (await fetch('./cursor')).json()
        }, 150)
      `,
      )
      await writeFile(
        join(folder, 'test.ts'),
        `
        export const seed = ({workspace}) => Bun.write(workspace + '/cursor', '1')
        export default async function check({frame, page, viewport, workspace}) {
          const next = viewport === 'desktop' ? 2 : 4
          await frame.getByRole('button', {name: 'Skip'}).click()
          await frame.getByText('Item ' + next).waitFor()
          await page.reload()
          await frame.getByText('Item ' + next).waitFor()
          await Bun.write(workspace + '/cursor', String(next + 1))
          await frame.getByText('Item ' + (next + 1)).waitFor()
        }
      `,
      )
      await previewServer(folder)
      return {
        outcome: 'completed',
        report: 'Ready.',
        checks: ['Skip, reload and show changes to the workspace while open.'],
        evidence: ['Both viewports advanced.'],
        changes: ['Built queue.'],
        outstanding: [],
      }
    })
    const before = await servers.list()
    const saved = await builder.publish(request.slug)
    let app = await servers.get(request.slug)
    for (let i = 0; i < 100 && app?.server === 'starting'; i++) {
      await delay(50)
      app = await servers.get(request.slug)
    }
    const port = app && servers.port(request.slug, app.revision)
    if (!port) throw new Error('App did not start. ' + JSON.stringify({ reviewed, saved, app }))
    const html = await (await fetch('http://127.0.0.1:' + port)).text()
    assert({
      given: 'two test interactions in the preview and a workspace with its own progress',
      should: 'register only after review and start on the original workspace with no snapshot',
      actual: [
        'readyForReview' in reviewed,
        before.length,
        'ok' in saved && saved.revision === app?.serverRevision,
        html.includes('Item 7'),
        await apps.migration.get(request.slug),
      ],
      expected: [true, 0, true, true, null],
    })
  } finally {
    servers.close()
    await rm(root, { recursive: true, force: true })
  }
})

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
    const workspace = agentWorkspace(root).directory
    const complete = Promise.withResolvers<void>()
    const deliveries: string[] = []
    const servers = guestAppServers(
      root,
      async () => {
        const pending = await pendingAppWakes(root)
        if (!pending.length) return
        deliveries.push(await readFile(join(workspace, 'counter-pending.md'), 'utf8'))
        await complete.promise
        await acknowledgeAppWakes(pending)
        await writeFile(join(workspace, 'result'), 'Total checked')
      },
      { graceMs: 6500, payments: true },
    )
    await servers.start()
    const guestHost = { identity: () => ({ folder: 'atlas', name: 'Atlas' }) } as unknown as AgentsHost
    const bridge = createAppGateway(guestHost, servers)
    const guest = createTestHttpApp([notes], {
      agents: guestHost,
      appGateway: bridge,
      assignments: { store: { stateDir: join(root, 'work') } } as AssignmentHost,
    })
    const vm = serve({
      fetch: (request) => {
        if (new URL(request.url).pathname !== '/agents/_api/_self/assignments') return guest.fetch(request)
        return Response.json({
          protocol: 1,
          agent: 'atlas',
          items: [
            {
              id: 'counter-check',
              revision: 'a'.repeat(64),
              title: 'Check the counter',
              status: 'queued',
              summary: 'Ready',
              requestCategory: 'decision',
              openQuestion: 'Check this total?',
              hasOpenInvitation: true,
              invitationRevision: 'c'.repeat(64),
              requestApp: { slug: 'counter', focus: 'row:3' },
              apps: [{ slug: 'counter', title: 'Counter', revision: 'b'.repeat(64), updatedAt: '2030-01-01' }],
            },
          ],
        })
      },
      port: 0,
      hostname: '127.0.0.1',
    })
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
      software: {
        profile: async () => ({
          registration: agent.registration,
          connected: true,
          settings: { install: 'ask', maintenance: true },
          history: [],
        }),
      },
    } as unknown as AgentsHost
    const gateway = createAppGateway(host)
    const { money, issuer } = await appCardFixture(root)
    const app = createTestHttpApp([notes], { agents: host, appGateway: gateway, money })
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
      const probeUrl = frame.slice(0, -1)
      const health = await fetch(probeUrl, { method: 'HEAD' })
      const forged = await fetch(probeUrl, { method: 'HEAD', headers: { Origin: 'null', 'X-Sky-App-Viewing': '1' } })
      assert({
        given: 'a shelf lookup, background traffic, a health probe and an opaque frame',
        should: 'leave updates eligible until the owner actually opens the app',
        actual: [health.status, forged.status, servers.activity.active('counter')],
        expected: [204, 503, false],
      })
      browser = await launchSharedBrowser()
      const page = await browser.newPage()
      page.setDefaultTimeout(12000)
      await page.goto(origin + '/needs-you')
      const link = page.getByRole('link', { name: 'Open app', exact: true })
      const globalTarget = await link.getAttribute('href')
      await page.goto(origin + '/agents/atlas/needs-you')
      await link.waitFor()
      const target = await link.getAttribute('href')
      await link.click()
      const view = page.frameLocator('.sky-hosted-app')
      await view.getByText('row:3').waitFor()
      const layout = () =>
        page.locator('.sky-hosted-app').evaluate((node) => {
          const { top, height } = node.getBoundingClientRect()
          return [
            top < 90,
            height > window.innerHeight * 0.75,
            document.documentElement.scrollWidth <= window.innerWidth,
          ]
        })
      const desktop = await layout()
      await page.setViewportSize({ width: 390, height: 844 })
      const mobile = await layout()
      await page.reload()
      await view.getByText('row:3').waitFor()
      assert({
        given: 'a focused decision on both Needs You pages',
        should: 'open directly, keep focus on reload and leave the viewport for the app on phone and desktop',
        actual: [
          globalTarget === target,
          target,
          desktop,
          mobile,
          await page.locator('.sky-app-choices').count(),
          deliveries.length,
        ],
        expected: [true, '/agents/atlas/apps/counter?focus=row%3A3', [true, true, true], [true, true, true], 0, 0],
      })
      await page.setViewportSize({ width: 1280, height: 800 })
      await view.getByRole('button', { name: 'Add' }).click()
      await view.getByText('a/b 1').waitFor()
      await view.getByText('ready').waitFor()
      await view.getByText('connected').waitFor()
      const ordinary = (await pendingAppWakes(root)).length
      await view.getByRole('button', { name: 'Check total' }).click()
      await view.getByText('Pending').waitFor()
      complete.resolve()
      await view.getByText('Total checked').waitFor()
      assert({
        given: 'a routine edit and a one-click review in the live frame',
        should: 'signal only for the review, save first and reflect the result without a reload or second send',
        actual: [ordinary, deliveries, await pendingAppWakes(root)],
        expected: [0, ['Check total 1'], []],
      })
      const framePath = (await page.locator('.sky-hosted-app').getAttribute('src'))!.split('#')[0]!
      const first = await money.cards.request(cardScope, exampleCard)
      const denied = await fetch(origin + '/money/_api/app-cards', {
        method: 'POST',
        headers: {
          'X-Sky-App-Frame': framePath,
          'Content-Type': 'application/json',
          Origin: 'null',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ ...first, slug: 'counter', action: 'authorize' }),
      })
      assert({
        given: 'the live guest server and an opaque origin with the frame path',
        should: 'load the server helper and deny direct authorization',
        actual: [await (await fetch(frame + 'payments')).json(), denied.status, issuer.requests.length],
        expected: [['counter', 'function', 'function', 'function', 'function'], 403, 0],
      })
      const second = await money.cards.request(cardScope, {
        ...exampleCard,
        focus: 'row:2',
        reference: 'attempt-2',
        amountMinor: 1200,
      })
      const focusRequest = (item: { id: string; focus: string }) =>
        view.locator('output').evaluate((_node, { id, focus }) => {
          window.parent.postMessage({ type: 'sky.payment.focus', id, focus }, '*')
        }, item)
      const region = page.getByRole('region', { name: 'Sky Payment Authorization' })
      await page.evaluate(({ id, focus }) => window.postMessage({ type: 'sky.payment.focus', id, focus }, '*'), first)
      await view.locator('output').evaluate((_node, { id, focus }) => {
        window.parent.postMessage({ type: 'sky.payment.focus', id, focus, amountMinor: 1 }, '*')
        window.addEventListener('message', (e) => {
          if (e.data.type === 'sky.payment.show') document.body.dataset.show = e.data.focus
          if (e.data.type === 'sky.payment.status') document.body.dataset.status = e.data.status
        })
      }, first)
      await focusRequest({ ...first, focus: 'row:2' })
      await delay(150)
      assert({
        given: 'a different source, guest-supplied terms or a mismatched focus',
        should: 'keep payment controls hidden',
        actual: await region.count(),
        expected: 0,
      })
      await focusRequest(first)
      await region.getByText('Atlas is requesting $24.56').waitFor()
      await region.getByText('Single-use card · $25 maximum').waitFor()
      await region.getByRole('button', { name: 'Next payment request' }).click()
      await view.locator('body[data-show="row:2"]').waitFor()
      await focusRequest(first)
      assert({
        given: 'a queue advance with no matching acknowledgment yet',
        should: 'remove the previous authorization',
        actual: await region.count(),
        expected: 0,
      })
      await focusRequest(second)
      await region.getByText('Atlas is requesting $12.00').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      assert({
        given: 'a narrow viewport',
        should: 'leave both choices visible without horizontal scrolling',
        actual: await region.evaluate(
          (node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().bottom <= innerHeight,
        ),
        expected: true,
      })
      await region.getByRole('button', { name: 'Decline' }).click()
      await view.locator('body[data-status="declined"]').waitFor()
      await region.getByRole('button', { name: 'Done' }).click()
      await page.setViewportSize({ width: 1280, height: 800 })
      await focusRequest(first)
      await region.getByRole('button', { name: 'Authorize $24.56' }).click()
      await view.locator('body[data-status="authorized"]').waitFor()
      await region.getByRole('button', { name: 'Done' }).click()
      assert({
        given: 'an opaque app with two requests, a phone decline and one desktop authorization',
        should: 'issue once, keep the same live app and avoid starting a host order',
        actual: [
          issuer.requests.length,
          issuer.requests[0]?.spend_limit,
          await view.locator('output').textContent(),
          await money.read((s) => s.orders.length),
          await page.title(),
        ],
        expected: [1, 2500, 'Total checked', 0, 'sky · Counter · Atlas · Agents'],
      })
      const checkout = await page.context().newPage()
      const provider = 'https://payments.example.org'
      await checkout.route('**/*', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body:
            route.request().isNavigationRequest() && route.request().frame() === checkout.mainFrame()
              ? '<p id="order-total">$24.56</p><p class="total">Total $19.00 $24.56</p><iframe src="https://other.example.org"></iframe><iframe src="' +
                provider +
                '"></iframe>'
              : '<input autocomplete="cc-number"><input autocomplete="cc-exp"><input autocomplete="cc-csc">',
        }),
      )
      await checkout.goto(exampleCard.checkoutOrigin)
      let attempted = false
      const ambiguous = await fillPayment(
        checkout,
        first.id,
        { totalSelector: '.total', fieldOrigin: provider },
        async () => {
          attempted = true
          return { ok: false, message: 'Unexpected release' }
        },
      ).catch(() => null)
      assert({
        given: 'two different prices in the selected total',
        should: 'stop before requesting fields',
        actual: [ambiguous, attempted],
        expected: [null, false],
      })
      const filled = await fillPayment(checkout, first.id, { fieldOrigin: provider }, async (action) => {
        if (action.op !== 'payments.fill') throw new Error('Unexpected checkout action')
        return {
          ok: true,
          message: 'Ready',
          fields: await money.cards.claim(cardScope, action.id, action.origin, action.amountMinor),
        }
      })
      assert({
        given: 'the registered guest checkout at a simulated merchant',
        should: 'fill privately without returning any payment fields or submitting',
        actual: [
          filled,
          await checkout.frameLocator('iframe').first().locator('input[autocomplete="cc-number"]').inputValue(),
          await checkout.frameLocator('iframe').last().locator('input[autocomplete="cc-number"]').inputValue(),
          checkout.url(),
        ],
        expected: [{ filled: true, amountMinor: 2456 }, '', 'synthetic-number', exampleCard.checkoutOrigin + '/'],
      })
      await checkout.close()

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
      await page.goto(url + '?focus=row%3A3')
      await page.getByText(/It will reconnect here/).waitFor()
      const offline = await (await fetch(api)).json()
      agent.status = 'running'
      await view.getByText('connected').waitFor()
      await view.getByText('row:3').waitFor()
      const healthy = await fetch(frame.slice(0, -1), { method: 'HEAD' })
      await writeFile(
        registration,
        JSON.stringify({ title: 'Scoreboard', version: '2', command: [process.execPath, 'server.ts'] }),
      )
      await servers.get('counter')
      // Wait beyond the test grace. The normal five-second visible-page check must renew it.
      await delay(6900)
      const software = async () => (await (await fetch(origin + '/agents/_api/atlas/software')).json()).waitingForApp
      const during = await servers.get('counter')
      const settings = await browser.newPage()
      settings.setDefaultTimeout(8000)
      await settings.goto(origin + '/agents/atlas/settings/software')
      await settings.getByText('Update ready. Waiting until you finish using Counter.').waitFor()
      const settingsTitle = await settings.title()
      await settings.close()
      assert({
        given: 'a replacement built while the owner is reading without clicking',
        should: 'keep the current frame running and explain the delay in the agent software status',
        actual: [
          settingsTitle,
          during?.title,
          during?.revision === summary.app.revision,
          await software(),
          await page.title(),
          (await fetch(probeUrl, { method: 'HEAD' })).status,
        ],
        expected: [
          'sky · Software & Updates · Atlas · Agents',
          'Counter',
          true,
          'Counter',
          'sky · Counter · Atlas · Agents',
          204,
        ],
      })
      await view.getByRole('button', { name: 'Add' }).click()
      await view.getByText('a/b 2').waitFor()
      const other = await browser.newPage()
      other.setDefaultTimeout(8000)
      await other.goto(url)
      await other.frameLocator('.sky-hosted-app').getByText('connected').waitFor()
      await page.locator('.sky-app-back').click()
      await page.getByText('Counter', { exact: true }).waitFor()
      await delay(6900)
      assert({
        given: 'one viewer returns to the app list while another is still reading',
        should: 'keep the same app running past the first viewer’s grace period',
        actual: [(await servers.get('counter'))?.revision === summary.app.revision, await software()],
        expected: [true, 'Counter'],
      })
      await other.close()
      const grace = servers.pending('counter')
      for (let i = 0; i < 200 && servers.pending('counter'); i++) await delay(50)
      assert({
        given: 'the last viewer has left the app',
        should: 'honor the grace period and switch automatically without waiting for another visit',
        actual: [!!grace, !!servers.pending('counter'), await software()],
        expected: [true, false, undefined],
      })
      await page.goto(url)
      await page.getByRole('heading', { name: 'Scoreboard' }).waitFor()
      await view.getByText('connected').waitFor()
      await view.getByRole('button', { name: 'Add' }).click()
      await view.getByText('a/b 3').waitFor()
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
        expected: [204, 503, 'sky · Scoreboard · Atlas · Agents', '3'],
      })
      agent.registration = 'atlas-v2'
      assert({
        given: 'a stopped VM, then a different registration on the same port',
        should: 'cache only the listing offline and reject requests through the old session',
        actual: [offline.app.offline, offline.frame, (await fetch(origin + next.frame + 'count')).status],
        expected: [true, undefined, 503],
      })
    } finally {
      complete.resolve()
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

test(
  {
    name: 'A guest browser can fill shipping before payment without submitting or exposing the address',
    timeout: 30_000,
  },
  async () => {
    const browser = await launchSharedBrowser()
    try {
      const page = await browser.newPage()
      const { checkoutOrigin } = exampleCard
      const shipping = {
        recipientLine: 'Jane Doe',
        line1: '123 Example Street',
        line2: 'Suite 7',
        locality: 'Sample City',
        region: 'WA',
        postalCode: '00001',
        country: 'US',
      }
      await page.route('**/*', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body:
            route.request().frame() === page.mainFrame()
              ? `
        <form onsubmit="event.preventDefault(); this.id='sent'">
          <input autocomplete="billing address-line1">
          <input autocomplete="cc-name" name="name">
          <input type="email" autocomplete="billing email">
          <input type="email" autocomplete="shipping email" name="email" required>
          <select autocomplete="shipping country"><option value=""></option><option value="US">United States</option></select>
          <input autocomplete="shipping given-name">
          <input autocomplete="shipping family-name">
          <input autocomplete="shipping address-line1">
          <input name="shipping_address_line2">
          <input name="checkout[shipping_address][city]">
          <select autocomplete="shipping address-level1"><option value=""></option><option value="US-WA">Washington</option></select>
          <input autocomplete="shipping postal-code">
          <input autocomplete="shipping tel" type="tel" required>
          <button>Submit</button>
        </form>
        <form id="newsletter"><input type="email" autocomplete="email"></form>
        <iframe src="https://other.example.org"></iframe>`
              : '<input autocomplete="shipping address-line1"><input type="email" autocomplete="shipping email">',
        }),
      )
      const href = checkoutOrigin + '/checkout#shipping'
      await page.goto(href)
      // Some stores have two sets of controls with the same autocomplete tokens and rendered boxes.
      await page
        .locator('form')
        .first()
        .evaluate((form) => {
          const mirrors = document.createElement('div')
          mirrors.setAttribute('aria-hidden', 'true')
          for (const el of form.querySelectorAll('input, select')) {
            const mirror = el.cloneNode(true) as HTMLElement
            mirror.tabIndex = -1
            mirrors.append(mirror)
          }
          form.prepend(mirrors)
        })
      const requests: unknown[] = []
      const result = await fillShipping(page, { checkoutOrigin }, async (action) => {
        requests.push(action)
        return { ok: true, message: 'Ready', shipping }
      })
      assert({
        given: 'a store with autofill mirrors, billing, a frame and unsaved required email and phone fields',
        should: 'fill only top-level shipping fields, identify the missing field and leave submission to the caller',
        actual: [
          requests,
          result,
          await page
            .locator('form:first-of-type > :is(input,select)')
            .evaluateAll((fields: HTMLInputElement[]) => fields.map((f) => f.value)),
          await page.frameLocator('iframe').locator('input').first().inputValue(),
          await page.locator('#sent').count(),
          page.url(),
        ],
        expected: [
          [{ op: 'payments.shippingDetails', checkoutOrigin }],
          { filled: false, missing: ['email', 'tel'] },
          [
            '',
            '',
            '',
            '',
            'US',
            'Jane',
            'Doe',
            shipping.line1,
            shipping.line2,
            shipping.locality,
            'US-WA',
            shipping.postalCode,
            '',
          ],
          '',
          0,
          href,
        ],
      })
      const contact = { ...shipping, country: 'United States', phone: '5550101', email: 'checkout@example.org' }
      const complete = await fillShipping(page, {}, async () => ({ ok: true, message: 'Ready', shipping: contact }))
      assert({
        given: 'a saved email and a merchant with a separate newsletter, billing and third-party frame',
        should: 'fill the checkout email alone and keep contact values out of the result',
        actual: [
          complete,
          await page.locator('form > input[name="email"]').inputValue(),
          await page
            .locator(
              'form > input[autocomplete="billing email"],#newsletter input,[aria-hidden="true"] :is(input,select)',
            )
            .evaluateAll((fields: HTMLInputElement[]) => fields.some((f) => f.value)),
          await page.frameLocator('iframe').locator('input[type=email]').inputValue(),
        ],
        expected: [{ filled: true, missing: [] }, contact.email, false, ''],
      })
      await page.locator('form > input[autocomplete="shipping address-line1"]').evaluate((el: HTMLInputElement) => {
        el.maxLength = 5
      })
      const truncated = await fillShipping(page, {}, async () => ({
        ok: true,
        message: 'Ready',
        shipping: contact,
      }))
      let lookups = 0
      const changed = async () => {
        lookups++
        await page.goto('https://different.example.org/')
        return { ok: true, message: 'Ready', shipping }
      }
      const mismatch = await fillShipping(page, { checkoutOrigin: 'https://different.example.org' }, changed).then(
        () => false,
        () => true,
      )
      const left = await fillShipping(page, { checkoutOrigin }, changed).then(
        () => '',
        (e: Error) => e.message,
      )
      assert({
        given: 'a complete address, a truncated field, a wrong merchant, then navigation during lookup',
        should: 'return only field status, reject the mismatch before lookup and keep the new document empty',
        actual: [
          truncated,
          mismatch,
          lookups,
          left,
          await page.locator('input[autocomplete="shipping address-line1"]').inputValue(),
        ],
        expected: [
          { filled: false, missing: ['address-line1'] },
          true,
          1,
          'Could not verify the shipping form. Check the current checkout and any partially filled fields.',
          '',
        ],
      })
    } finally {
      await browser.close()
    }
  },
)
