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

// One scenario waits out the 5-second browser close limit.
test('A stuck page or browser ends one read and the next read gets a new browser', { timeout: 20_000 }, async () => {
  const site = 'https://catalog.example.org/'
  const never = () => new Promise<never>(() => {})
  const binary = spyOn(browserDriver, 'browserBinary').mockResolvedValue('/mock/chromium')
  let displayCloses = 0
  const display = spyOn(xvfb, 'ensureVirtualDisplay').mockResolvedValue({
    display: undefined,
    managed: false,
    close: async () => {
      displayCloses += 1
    },
  })
  const attempt = async (stuck: 'evaluate' | 'newPage' | 'launch' | 'close' | 'socket' | 'guard') => {
    displayCloses = 0
    const profile = await mkdtemp(join(tmpdir(), 'sky-public-stuck-'))
    let launches = 0
    let closes = 0
    let finishLaunch = () => {}
    const launch = spyOn(chromium, 'launchPersistentContext').mockImplementation(async () => {
      const first = ++launches === 1
      const makePage = () => {
        let url = 'about:blank'
        const page = {
          context: () => context,
          on: () => page,
          goto: async (target: string) => {
            url = target
            return { ok: () => true, status: () => 200 }
          },
          waitForLoadState: async () => {},
          url: () => url,
          evaluate: () =>
            url === site + 'stuck' ? never() : Promise.resolve({ title: 'Atlas', text: 'Oak desk', links: [] }),
          close: () => (url === site + 'stuck' ? never() : Promise.resolve()),
        }
        return page
      }
      const context = {
        pages: () => [makePage()],
        newPage: async () => (first && stuck === 'newPage' ? never() : makePage()),
        routeWebSocket: async () => {
          if (first && stuck === 'socket') await never()
        },
        route: async () => {},
        newCDPSession: async () => (first && stuck === 'guard' ? never() : { on: () => {}, send: async () => ({}) }),
        once: () => {},
        close: async () => {
          closes += 1
          if (first && stuck === 'close') await never()
        },
      }
      if (first && stuck === 'launch') await new Promise<void>((resolve) => (finishLaunch = resolve))
      return context as unknown as BrowserContext
    })
    try {
      // A waiting read checks a busy profile every 250ms, so its own limit must be well above that.
      const tool = publicPageTool(new AbortController().signal, profile, undefined, 60_000, 1000)
      const run = (path: string) =>
        tool.execute('visit', { url: site + path }, undefined, undefined, {} as never).then(
          () => 'read',
          (error: Error) => JSON.parse(error.message).rule,
        )
      const reads = [run('stuck'), run('desk')]
      const first = await reads[0]
      finishLaunch()
      // A launch that finishes late still holds the profile until it is closed.
      const second = await reads[1]
      const third = await run('chair')
      return [first, second, third, launches, closes, displayCloses]
    } finally {
      await closePublicBrowser()
      launch.mockRestore()
      await rm(profile, { recursive: true, force: true })
    }
  }
  try {
    assert({
      given:
        'a page that never answers, a tab that never opens, a late launch, a browser that never closes and setup that never finishes',
      should: 'fail only the stuck read, close its browser and display once and reuse the replacement',
      actual: [
        await attempt('evaluate'),
        await attempt('newPage'),
        await attempt('launch'),
        await attempt('close'),
        await attempt('socket'),
        await attempt('guard'),
      ],
      expected: Array.from({ length: 6 }, () => ['navigation', 'read', 'read', 2, 1, 1]),
    })
  } finally {
    display.mockRestore()
    binary.mockRestore()
  }
})

test('Late results from an expired read leave the replacement browser alone', { timeout: 20_000 }, async () => {
  const site = 'https://catalog.example.org/'
  const binary = spyOn(browserDriver, 'browserBinary').mockResolvedValue('/mock/chromium')
  const display = spyOn(xvfb, 'ensureVirtualDisplay').mockResolvedValue({
    display: undefined,
    managed: false,
    close: async () => {},
  })
  const attempt = async (late: 'newPage' | 'close') => {
    const root = await mkdtemp(join(tmpdir(), 'sky-public-late-'))
    const pages: number[] = []
    const closes: number[] = []
    const lateCall = Promise.withResolvers<void>()
    const inUse = Promise.withResolvers<void>()
    const finishRead = Promise.withResolvers<void>()
    let lateCalls = 0
    const launch = spyOn(chromium, 'launchPersistentContext').mockImplementation(async () => {
      const index = pages.push(0) - 1
      closes.push(0)
      const wait = () => {
        lateCalls += 1
        return lateCall.promise
      }
      const makePage = () => {
        let url = 'about:blank'
        const page = {
          context: () => context,
          on: () => page,
          goto: async (target: string) => {
            url = target
            if (target === site + 'replacement') {
              inUse.resolve()
              await finishRead.promise
            }
            return { ok: () => true, status: () => 200 }
          },
          waitForLoadState: async () => {},
          url: () => url,
          evaluate: async () => ({ title: 'Atlas', text: 'Oak desk', links: [] }),
          close: async () => {},
        }
        return page
      }
      const context = {
        pages: () => [makePage()],
        newPage: async () => {
          pages[index]! += 1
          if (late === 'newPage' && index === 0 && pages[index] === 2) await wait()
          return makePage()
        },
        routeWebSocket: async () => {},
        route: async () => {},
        newCDPSession: async () => ({ on: () => {}, send: async () => ({}) }),
        once: () => {},
        close: async () => {
          closes[index]! += 1
          if (late === 'close' && index === 0) await wait()
        },
      }
      return context as unknown as BrowserContext
    })
    try {
      const run = (path: string, profile: string) =>
        publicPageTool(new AbortController().signal, join(root, profile), undefined, 60_000, 1000)
          .execute('visit', { url: site + path }, undefined, undefined, {} as never)
          .then(
            () => 'read',
            (error: Error) => JSON.parse(error.message).rule,
          )
      // Changing the profile makes the warm session stale, so the next read has to close it first.
      const next = late === 'close' ? 'second' : 'first'
      const warm = await run('warm', 'first')
      const expired = await run('expired', next)
      const replacement = run('replacement', next)
      await Promise.race([inUse.promise, replacement])
      if (late === 'newPage') lateCall.reject(new Error('Target closed'))
      else lateCall.resolve()
      // Give the expired read time to resume while the replacement is still in use.
      await delay(100)
      finishRead.resolve()
      return [warm, expired, await replacement, await run('reused', next), lateCalls, pages, [...closes]]
    } finally {
      finishRead.resolve()
      lateCall.resolve()
      await closePublicBrowser()
      launch.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  }
  try {
    assert({
      given: 'a warm tab that fails, and a stale browser that closes, only after a replacement is in use',
      should: 'keep the replacement open, open no extra tab in it and reuse it for the next read',
      actual: [await attempt('newPage'), await attempt('close')],
      expected: [
        ['read', 'navigation', 'read', 'read', 1, [2, 2], [1, 0]],
        ['read', 'navigation', 'read', 'read', 1, [1, 2], [1, 0]],
      ],
    })
  } finally {
    display.mockRestore()
    binary.mockRestore()
  }
})

test('An expired read loses request permission even when its page never answers', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'sky-public-expired-'))
  const never = () => new Promise<never>(() => {})
  let route!: (route: unknown) => Promise<void>
  let stuckPage: unknown
  let finishLookup = () => {}
  const binary = spyOn(browserDriver, 'browserBinary').mockResolvedValue('/mock/chromium')
  const display = spyOn(xvfb, 'ensureVirtualDisplay').mockResolvedValue({
    display: undefined,
    managed: false,
    close: async () => {},
  })
  const send = async (url: string) => {
    let outcome = 'pending'
    await route({
      request: () => ({
        url: () => url,
        isNavigationRequest: () => false,
        postData: () => null,
        method: () => 'GET',
        resourceType: () => 'fetch',
        headers: () => ({}),
        redirectedFrom: () => null,
        frame: () => ({ page: () => stuckPage }),
      }),
      fallback: async () => {
        outcome = 'allowed'
      },
      abort: async () => {
        outcome = 'denied'
      },
    })
    return outcome
  }
  const site = 'https://catalog.example.org/'
  let before: Promise<string> | undefined
  let during: Promise<string> | undefined
  const launch = spyOn(chromium, 'launchPersistentContext').mockImplementation(async () => {
    const makePage = () => {
      const page = {
        context: () => context,
        on: () => page,
        goto: async () => {
          stuckPage = page
          before = send(site)
          during = send('https://slow.example.org/')
          return { ok: () => true, status: () => 200 }
        },
        waitForLoadState: async () => {},
        url: () => site,
        evaluate: never,
        close: never,
      }
      return page
    }
    const context = {
      pages: () => [makePage()],
      newPage: async () => makePage(),
      routeWebSocket: async () => {},
      route: async (_pattern: string, handler: typeof route) => {
        route = handler
      },
      newCDPSession: async () => ({ on: () => {}, send: async () => ({}) }),
      once: () => {},
      close: async () => {},
    }
    return context as unknown as BrowserContext
  })
  try {
    const resolve = async (host: string) => {
      if (host === 'slow.example.org') await new Promise<void>((done) => (finishLookup = done))
      return [{ address: '93.184.216.34' }]
    }
    const tool = publicPageTool(new AbortController().signal, profile, resolve, 60_000, 150)
    const rule = await tool.execute('visit', { url: site }, undefined, undefined, {} as never).then(
      () => 'read',
      (error: Error) => JSON.parse(error.message).rule,
    )
    const after = await send(site)
    finishLookup()
    assert({
      given: 'requests before expiry, waiting on DNS at expiry and after expiry',
      should: 'allow only the first',
      actual: [rule, await before, await during, after],
      expected: ['navigation', 'allowed', 'denied', 'denied'],
    })
  } finally {
    await closePublicBrowser()
    launch.mockRestore()
    display.mockRestore()
    binary.mockRestore()
    await rm(profile, { recursive: true, force: true })
  }
})

test('Canceling a stuck read stops it without starting the reads behind it', async () => {
  const controller = new AbortController()
  const binary = spyOn(browserDriver, 'browserBinary').mockImplementation(() => new Promise<never>(() => {}))
  try {
    const tool = publicPageTool(controller.signal)
    const run = () =>
      tool
        .execute('visit', { url: 'https://catalog.example.org/' }, undefined, undefined, {} as never)
        .catch((error: Error) => error.message)
    const reads = [run(), run()]
    await delay(20)
    controller.abort(new Error('Stopped by the owner.'))
    assert({
      given: 'a canceled assignment with one stuck read and one waiting',
      should: 'keep the cancellation reason and leave the waiting read unopened',
      actual: [await Promise.all(reads), binary.mock.calls.length],
      expected: [['Stopped by the owner.', 'Stopped by the owner.'], 1],
    })
  } finally {
    binary.mockRestore()
  }
})
