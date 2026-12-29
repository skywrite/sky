import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { serve } from '@hono/node-server'
import { chromium, type FrameLocator, type Page } from 'playwright'
import { guestAppServers } from '#lib/agents/appServers.ts'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { atomicWrite, hash } from '#lib/outbox/files.ts'
import { createAppGateway, type AppGateway } from '#service/handler/views/appGateway.ts'
import { readServerBuild, registerBuild } from './serverBuild.ts'

type Fixtures = { workspace: string; directory: string }
type Interaction = Fixtures & { page: Page; frame: FrameLocator; viewport: string }

function listen(gateway: AppGateway, shell?: () => string) {
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) =>
      shell && new URL(request.url).pathname === '/'
        ? new Response(shell(), { headers: { 'content-type': 'text/html' } })
        : gateway.http(request),
  })
  server.on('upgrade', gateway.upgrade)
  const port = (server.address() as { port: number }).port
  return {
    port,
    close() {
      gateway.close()
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
    },
  }
}

/** Standalone harness command. Exercise the candidate behind both real gateways using disposable data. */
export async function previewServer(folder: string) {
  await atomicWrite(folder + '.preview', 'pending')
  const build = await readServerBuild((name) => readFile(join(folder, name), 'utf8'))
  const executablePath = await browserBinary()
  if (!executablePath) throw new Error('Install Chromium in the VM to preview this app.')
  const test: {
    seed?: (files: Fixtures) => Promise<void>
    default: (context: Interaction) => Promise<void>
  } = await import(pathToFileURL(join(folder, 'test.ts')).href)
  if (typeof test.default !== 'function') throw new Error('Export a default interaction check from test.ts.')
  const root = await mkdtemp(join(tmpdir(), 'sky-app-preview-'))
  const servers = guestAppServers(root)
  let guest: ReturnType<typeof listen> | undefined
  let owner: ReturnType<typeof listen> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    const slug = 'preview'
    const key = hash(slug)
    const workspace = join(root, 'workspaces', key)
    const directory = join(root, 'app-servers', slug)
    await mkdir(workspace, { recursive: true })
    await mkdir(directory, { recursive: true })
    await test.seed?.({ workspace, directory })
    await registerBuild(root, slug, build, key)
    await servers.start()
    let app = await servers.get(slug)
    for (let i = 0; i < 200 && app?.server === 'starting'; i++) {
      await delay(50)
      app = await servers.get(slug)
    }
    if (app?.server !== 'running') {
      const log = await readFile(join(directory, 'server.log'), 'utf8').catch(() => '')
      throw new Error('The preview server failed to start. ' + log.slice(-1000))
    }
    const mock = {
      identity: () => true,
      requireOwner: () => {
        throw new Error('Preview has no owner account.')
      },
      withAgent: async () => false,
    }
    guest = listen(createAppGateway(mock, servers))
    const port = guest.port
    const gateway = createAppGateway({
      identity: () => undefined,
      requireOwner: () => {},
      withAgent: (_key, check) => check({ registration: slug, port }),
    })
    let src = ''
    owner = listen(
      gateway,
      () =>
        '<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0}iframe{display:block;margin:auto;width:min(100%,980px);height:max(420px,calc(100dvh - 240px));border:0}</style>' +
        '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" src="' +
        src +
        '"></iframe>',
    )
    const origin = 'http://127.0.0.1:' + owner.port
    src = gateway.open(origin, { key: slug, registration: slug }, port, app)
    browser = await chromium.launch({ executablePath, headless: true })
    for (const [viewport, width, height] of [
      ['desktop', 1280, 840],
      ['phone', 390, 844],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' })
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      )
      await page.goto(origin + '/')
      const frame = page.frameLocator('iframe')
      await frame.locator('body').waitFor()
      const screenshot = folder + '.' + viewport + '.png'
      await page.screenshot({ path: screenshot, animations: 'disabled' })
      const overflow = () => frame.locator('html').evaluate((node) => node.scrollWidth > node.clientWidth + 1)
      if (await overflow()) errors.push('Horizontal overflow on load.')
      await test.default({ frame, page, viewport, workspace, directory })
      if (await overflow()) errors.push('Horizontal overflow after interaction.')
      if (errors.length) throw new Error(viewport + ' preview failed. ' + errors.join(' '))
      await page.close()
      console.info(viewport + ' interaction passed. Preview saved to ' + screenshot)
    }
    await atomicWrite(folder + '.preview', build.version)
  } finally {
    owner?.close()
    guest?.close()
    servers.close()
    await browser?.close()
    await rm(root, { recursive: true, force: true })
  }
}

if (import.meta.main) await previewServer(resolve(process.argv[2]!))
