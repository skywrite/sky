import { spyOn } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { assert, test } from '#test'
import { piCall } from '#test/pi.ts'
import { forward } from '../inference/policy.ts'
import * as terminal from './mod.ts'
import { piSession } from './pi.ts'
import * as browser from './publicPage.ts'

test(
  'The guest browser reads a rendered listing in a persistent research profile and refuses page writes',
  { timeout: 60000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'sky-public-browser-'))
    const launch = chromium.launchPersistentContext.bind(chromium)
    const home = 'https://catalog.example.org/'
    const listing = home + 'desk'
    const requests: string[] = []
    const blocked: string[] = []
    const contexts: string[] = []
    const mock = spyOn(chromium, 'launchPersistentContext').mockImplementation(async (dir, options) => {
      if (dir !== profile) throw new Error('Unexpected browser profile')
      contexts.push(dir)
      const context = await launch(dir, {
        ...options,
        args: [...(options?.args ?? []), '--host-resolver-rules=MAP * ~NOTFOUND'],
      })
      context.on('requestfailed', (req) => blocked.push(req.url()))
      // This handler runs only for requests the real browser guard allowed. No live store or network.
      await context.route('**/*', async (route) => {
        const request = route.request()
        const url = request.url()
        requests.push(request.method() + ' ' + url)
        if (url === home + 'redirect')
          return route.fulfill({ status: 302, headers: { location: 'https://127.0.0.1/private' } })
        if (url === home + 'missing') return route.fulfill({ status: 404, body: 'Missing' })
        if (url === home + 'price')
          return route.fulfill({ status: 200, contentType: 'text/plain', body: 'USD 48, in stock' })
        const body =
          url === home
            ? '<title>Atlas</title><a href="/desk">Oak desk</a><a href="file:///private">Local</a><script>localStorage.setItem("style","Oak")</script>'
            : `<title>Desk</title><p>Loading...</p><script>
        Promise.allSettled([fetch('/order',{method:'POST',body:'blocked'}),fetch('https://private.example.org/item')])
          .then(()=>fetch('/price')).then(response=>response.text()).then(price=>{
            document.querySelector('p').textContent=localStorage.getItem('style')+' desk. '+price
          })
        </script>`
        await route.fulfill({ status: 200, contentType: 'text/html', body })
      })
      return context
    })
    const signal = AbortSignal.timeout(50000)
    const tool = browser.publicPageTool(signal, profile, async (host) => [
      { address: host === 'catalog.example.org' ? '93.184.216.34' : '127.0.0.1' },
    ])
    async function read(url: string, waitForText?: string) {
      const result = await tool.execute('visit', { url, waitForText }, undefined, undefined, {} as never)
      const message = result.content[0]
      if (message?.type !== 'text') throw new Error('Expected browser text')
      return JSON.parse(message.text)
    }
    const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const registration = spyOn(browser, 'publicPageTool').mockReturnValue(tool)
    try {
      const first = await read(home)
      const desk = await read(first.links[0].url, 'in stock')
      assert({
        given:
          'a retailer link and a listing that loads price with JavaScript and tries to send a POST and a private request',
        should:
          'reuse one persistent context across sequential reads while blocking unrelated writes and private destinations',
        actual: [
          first.links,
          desk.title,
          desk.url,
          desk.text,
          contexts.length,
          requests,
          blocked.includes(home + 'order'),
          blocked.includes('https://private.example.org/item'),
        ],
        expected: [
          [{ label: 'Oak desk', url: listing }],
          'Desk',
          listing,
          'Oak desk. USD 48, in stock',
          1,
          ['GET ' + home, 'GET ' + listing, 'GET ' + home + 'price'],
          true,
          true,
        ],
      })
      const redirect = await read(home + 'redirect').catch((error: Error) => error.message)
      const missing = await read(home + 'missing').catch((error: Error) => error.message)
      assert({
        given: 'an unsafe redirect and a missing listing',
        should: 'deny the redirect in Chromium and report an actual HTTP failure without inventing page evidence',
        actual: [
          String(redirect).includes('could not open'),
          blocked.includes(home + 'redirect'),
          String(missing).includes('HTTP 404'),
        ],
        expected: [true, true, true],
      })
      const submitted: string[] = []
      const progress: string[] = []
      const outcome = {
        outcome: 'completed',
        report: 'Verified the desk listing.',
        checks: ['Read the displayed price.'],
        evidence: [listing, 'Oak desk. USD 48, in stock'],
        changes: [],
        outstanding: [],
      }
      const network = async (url: string, init: RequestInit) => {
        const request = new Request(url, init)
        const data = Buffer.from(await request.arrayBuffer()).toString('base64')
        return forward(
          { id: 1, url, type: request.headers.get('content-type') ?? '', beta: '', data },
          request.signal,
          async () => true,
          (async (_endpoint, options) => {
            submitted.push(String(options?.body))
            if (submitted.length === 1) return piCall('toolu_home', 'read_public_page', { url: home })
            if (submitted.length === 2)
              return piCall('toolu_desk', 'read_public_page', { url: listing, waitForText: 'in stock' })
            return piCall('toolu_report', 'finish_mission', outcome)
          }) as typeof fetch,
          async () => 'mock',
        )
      }
      const report = await piSession(
        { provider: 'anthropic', model: 'claude-opus-5-5', network },
        profile,
        { objective: 'Check the public store at ' + home },
        signal,
        (line) => progress.push(line),
      )
      assert({
        given: 'a managed terminal mission with a scripted model and real Chromium',
        should:
          'offer browser guidance, report both successful reads, and return the link and rendered evidence in one mission',
        actual: [
          submitted[0].includes('real Chromium'),
          submitted[1].includes(listing),
          submitted[2].includes('Oak desk. USD 48, in stock'),
          progress,
          report,
        ],
        expected: [
          true,
          true,
          true,
          [
            'Pi · 1 · read_public_page',
            'Pi · read_public_page succeeded',
            'Pi · 2 · read_public_page',
            'Pi · read_public_page succeeded',
          ],
          outcome,
        ],
      })
    } finally {
      await browser.closePublicBrowser()
      registration.mockRestore()
      guest.mockRestore()
      mock.mockRestore()
      await rm(profile, { recursive: true, force: true })
    }
  },
)

test('A page whose script never stops fails alone and Chromium reads the next page', { timeout: 60000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'sky-public-busy-'))
  const launch = chromium.launchPersistentContext.bind(chromium)
  const home = 'https://catalog.example.org/'
  let launches = 0
  const mock = spyOn(chromium, 'launchPersistentContext').mockImplementation(async (dir, options) => {
    launches += 1
    const context = await launch(dir, {
      ...options,
      args: [...(options?.args ?? []), '--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    await context.route('**/*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: route.request().url().endsWith('/busy')
          ? '<title>Busy</title><p>Atlas</p><script>setTimeout(() => { for (;;); }, 50)</script>'
          : '<title>Desk</title><p>Oak desk</p>',
      }),
    )
    return context
  })
  const tool = browser.publicPageTool(
    AbortSignal.timeout(50000),
    profile,
    async () => [{ address: '93.184.216.34' }],
    60_000,
    8000,
  )
  const read = (path: string) =>
    tool.execute('visit', { url: home + path }, undefined, undefined, {} as never).then(
      (result) => (result.content[0]?.type === 'text' ? JSON.parse(result.content[0].text).text : ''),
      (error: Error) => JSON.parse(error.message).rule,
    )
  try {
    assert({
      given: 'a normal page, a page stuck in a script, and two more pages in one queue',
      should: 'report only the stuck page and continue in a new browser',
      actual: [await Promise.all(['desk', 'busy', 'desk', 'desk'].map(read)), launches],
      expected: [['Oak desk', 'navigation', 'Oak desk', 'Oak desk'], 2],
    })
  } finally {
    await browser.closePublicBrowser()
    mock.mockRestore()
    await rm(profile, { recursive: true, force: true })
  }
})
