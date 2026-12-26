import { spyOn } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type BrowserContext, type Page } from 'playwright'
import * as browserDriver from '#lib/browser/mcp/browserDriver.ts'
import * as xvfb from '#lib/browser/xvfb.ts'
import { assert, test } from '#test'
import { closePublicBrowser, publicPageTool, publicRequests } from './publicPage.ts'

test('Guest research admits only public HTTPS reads and checks each destination independently', async () => {
  const resolved: string[] = []
  const allow = publicRequests(async (host) => {
    resolved.push(host)
    if (host === 'unreachable.example.org') throw new Error('No answer')
    const address = { address: '93.184.216.34' }
    return host === 'mixed.example.org' ? [address, { address: '192.168.0.1' }] : [address]
  })
  const check = (url: string, method = 'GET') => allow(new URL(url), method)
  const site = 'https://catalog.example.org/'
  assert({
    given:
      'a page, a second script from the same site, unsafe destinations, changes, mixed addresses and a failed lookup',
    should: 'reuse a checked host for one page and refuse hidden local access and non-read operations',
    actual: [
      await check(site),
      await check(site + 'script', 'HEAD'),
      await check(site + 'order', 'POST'),
      await check('file:///private'),
      await check('http://catalog.example.org/'),
      await check('https://localhost/'),
      await check('https://127.0.0.1/'),
      await check('https://name:password@catalog.example.org/'),
      await check('https://catalog.example.org:8999/'),
      await check('https://mixed.example.org/'),
      await check('https://unreachable.example.org/'),
      resolved,
    ],
    expected: [
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      ['catalog.example.org', 'mixed.example.org', 'unreachable.example.org'],
    ],
  })
})

test('The read tool accepts only a page and optional visible text and honors cancellation', async () => {
  const controller = new AbortController()
  const tool = publicPageTool(controller.signal)
  const run = (input: unknown) =>
    tool.execute('visit', input, undefined, undefined, {} as never).then(
      () => false,
      () => true,
    )
  const url = 'https://catalog.example.org/'
  const problem = await tool
    .execute('visit', { url: 'https://user:private@catalog.example.org/' }, undefined, undefined, {} as never)
    .then(
      () => '',
      (error: Error) => error.message,
    )
  assert({
    given: 'a URL with embedded credentials',
    should: 'explain the public page rule to Pi without returning the credential',
    actual: [JSON.parse(problem).rule, JSON.parse(problem).field, problem.includes('private')],
    expected: ['public_https', 'url', false],
  })
  const fields = await Promise.all(
    ['profile', 'headers', 'method', 'script', 'password'].map((field) => run({ url, [field]: 'forbidden' })),
  )
  controller.abort()
  assert({
    given: 'extra arguments or a canceled assignment',
    should: 'reject them before starting Chromium',
    actual: [...fields, await run({ url })],
    expected: [true, true, true, true, true, true],
  })
})

test('Sequential read_public_page calls reuse one persistent Chromium context and close cleanly on idle or shutdown', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'sky-public-reuse-'))
  let launches = 0
  let contextCloses = 0
  let openedPages = 0
  let closedPages = 0
  const resolvedHosts: string[] = []
  const binary = spyOn(browserDriver, 'browserBinary').mockResolvedValue('/mock/chromium')
  const display = spyOn(xvfb, 'ensureVirtualDisplay').mockResolvedValue({
    display: undefined,
    managed: false,
    close: async () => {},
  })
  const launch = spyOn(chromium, 'launchPersistentContext').mockImplementation(async () => {
    launches += 1
    let currentRoute: ((route: unknown) => Promise<void>) | undefined
    const closeHandlers: Array<() => void> = []
    const makePage = (): Page => {
      openedPages += 1
      let currentUrl = 'about:blank'
      const page = {
        context: () => fakeContext,
        on: () => page,
        goto: async (targetUrl: string) => {
          currentUrl = targetUrl
          if (currentRoute) {
            let allowed = false
            await currentRoute({
              request: () => ({
                url: () => targetUrl,
                isNavigationRequest: () => true,
                postData: () => null,
                method: () => 'GET',
                resourceType: () => 'document',
                headers: () => ({}),
                redirectedFrom: () => null,
                frame: () => ({ page: () => page }),
              }),
              fallback: async () => {
                allowed = true
              },
              abort: async () => {
                allowed = false
              },
            })
            if (!allowed) throw new Error('Blocked')
          }
          return { ok: () => true, status: () => 200 }
        },
        waitForLoadState: async () => {},
        url: () => currentUrl,
        evaluate: async () => ({
          title: 'Atlas',
          text: 'Rendered content for ' + currentUrl,
          truncated: false,
          links: [],
        }),
        close: async () => {
          closedPages += 1
        },
      }
      return page as unknown as Page
    }
    const anchor = makePage()
    const fakeContext = {
      pages: () => [anchor],
      newPage: async () => makePage(),
      routeWebSocket: async () => {},
      route: async (_pattern: string, handler: (route: unknown) => Promise<void>) => {
        currentRoute = handler
      },
      newCDPSession: async () => ({
        on: () => {},
        send: async () => ({}),
      }),
      once: (event: string, handler: () => void) => {
        if (event === 'close') closeHandlers.push(handler)
      },
      close: async () => {
        contextCloses += 1
        for (const handler of closeHandlers.splice(0)) handler()
      },
    }
    return fakeContext as unknown as BrowserContext
  })
  try {
    const controller = new AbortController()
    const tool = publicPageTool(
      controller.signal,
      profile,
      async (host) => {
        resolvedHosts.push(host)
        return [{ address: '93.184.216.34' }]
      },
      40,
    )
    const run = async (url: string) => {
      const result = await tool.execute('visit', { url }, undefined, undefined, {} as never)
      const part = result.content[0]
      if (part?.type !== 'text') throw new Error('Expected text result')
      return JSON.parse(part.text) as { url: string; text: string }
    }
    const first = await run('https://catalog.example.org/a')
    const second = await run('https://catalog.example.org/b')
    const afterTwo = [launches, contextCloses, openedPages, closedPages]

    // Wait for the short idle timer to close Chromium cleanly.
    await delay(90)
    const afterIdle = [launches, contextCloses]

    // A later call relaunches cleanly and closePublicBrowser() tears it down explicitly.
    const third = await run('https://catalog.example.org/c')
    await closePublicBrowser()
    assert({
      given: 'two sequential reads, an idle timeout, a third read, and an explicit close',
      should:
        'reuse one Chromium context across sequential reads, re-check DNS per call, auto-close on idle, and close cleanly',
      actual: [first.url, second.url, third.url, afterTwo, afterIdle, launches, contextCloses, resolvedHosts],
      expected: [
        'https://catalog.example.org/a',
        'https://catalog.example.org/b',
        'https://catalog.example.org/c',
        [1, 0, 3, 2],
        [1, 1],
        2,
        2,
        ['catalog.example.org', 'catalog.example.org', 'catalog.example.org'],
      ],
    })
  } finally {
    await closePublicBrowser()
    launch.mockRestore()
    display.mockRestore()
    binary.mockRestore()
    await rm(profile, { recursive: true, force: true })
  }
})
