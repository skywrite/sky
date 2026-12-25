import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { browser } from './browser.ts'
import { defaults, recent } from './state.ts'

test(
  {
    name: 'The host browser preserves one agent session and submits only the reviewed form',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'sky-browser-agent-'))
    const launch = chromium.launchPersistentContext.bind(chromium)
    const receipts: string[] = []
    const cookies: boolean[] = []
    const blocked: string[] = []
    let extra = false
    let redirectPost = false
    // No live account, DNS or upstream server. Fulfil only requests that pass the
    // real broker routing policy, including the actual browser-generated POST.
    const mock = spyOn(chromium, 'launchPersistentContext').mockImplementation(async (dir, options) => {
      const context = await launch(dir, options)
      context.on('requestfailed', (request) => {
        if (request.failure()?.errorText.includes('BLOCKED_BY_CLIENT')) blocked.push(request.url())
      })
      await context.route('**/*', async (route) => {
        const req = route.request()
        if (req.url() === 'https://example.com/redirect')
          return route.fulfill({ status: 302, headers: { location: 'https://example.org/other' } })
        if (req.method() === 'POST') {
          receipts.push(req.postData() ?? '')
          if (redirectPost) return route.fulfill({ status: 307, headers: { location: '/other' } })
          return route.fulfill({ status: 200, body: 'Accepted' })
        }
        if (req.isNavigationRequest())
          cookies.push((await req.allHeaders()).cookie?.includes('session=example') ?? false)
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          headers: { 'set-cookie': 'session=example; Secure; HttpOnly; Max-Age=3600; Path=/' },
          body:
            '<body>Sample form<form method="post" action="/post"><input type="text" name="text">' +
            (extra ? '<input type="hidden" name="unexpected" value="extra">' : '') +
            '</form></body>',
        })
      })
      return context
    })
    const url = 'https://example.com/'
    const destination = url + 'post'
    const settings = {
      ...defaults,
      browserSites: ['example.com'],
      publish: 'review' as const,
      publishAt: [destination],
    }
    const action = {
      op: 'submit' as const,
      purpose: 'publish' as const,
      url,
      destination,
      form: 0,
      fields: [{ name: 'text', value: 'Example' }],
    }
    const check = async () => {}
    const resolve = async () => '--host-resolver-rules=MAP * ~NOTFOUND'
    try {
      const result = await browser(root, settings, { op: 'browse', url }, check, resolve)
      const trace = randomUUID()
      const posted = await browser(root, settings, action, check, resolve, { trace, actor: 'agent' })
      const navigations = (await recent(root)).filter((e) => e.trace === trace)
      assert({
        given: 'an approved browser form',
        should: 'tie the navigation to the action and store only the origin',
        actual: [
          navigations.map((e) => [e.operation, e.target, e.evidence]),
          JSON.stringify(navigations).includes('Example'),
        ],
        expected: [
          [
            ['POST', 'https://example.com', 'observed'],
            ['GET', 'https://example.com', 'observed'],
          ],
          false,
        ],
      })
      extra = true
      const rejected = await browser(root, settings, action, check, resolve).then(
        () => false,
        () => true,
      )
      await browser(join(root, 'second'), settings, { op: 'browse', url }, check, resolve)
      const redirected = await browser(root, settings, { op: 'browse', url: url + 'redirect' }, check, resolve).then(
        () => true,
        () => false,
      )
      assert({
        given: 'a redirect outside the authorized origin',
        should: 'block it in Chromium before network resolution',
        actual: [redirected, blocked],
        expected: [false, [url + 'redirect']],
      })
      assert({
        given: 'a saved cookie, two separate agent profiles and a changed hidden field',
        should: 'persist only the first session and submit exactly one matching form',
        actual: [result.content?.includes('Sample form'), posted.ok, rejected, receipts, cookies],
        expected: [true, true, true, ['text=Example'], [false, true, true, false]],
      })
      extra = false
      redirectPost = true
      const forwarded = await browser(root, settings, action, check, resolve).then(
        () => true,
        () => false,
      )
      assert({
        given: 'the approved endpoint asks Chromium to repeat the POST elsewhere on the same site',
        should: 'block the second POST and leave delivery unconfirmed',
        actual: [forwarded, blocked.length, receipts.length],
        expected: [false, 2, 2],
      })
    } finally {
      mock.mockRestore()
      await rm(root, { force: true, recursive: true })
    }
  },
)
