import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Page } from 'playwright'
import { launchSharedBrowser } from '../httpWysiwygE2eTestHelpers.ts'
import type { MadeHostOptions } from './createMadeHost.ts'
import { madeFixture } from './testHelpers.ts'

type MadeFixture = Awaited<ReturnType<typeof madeFixture>>

/** The made-up Sky Made served to a real browser. A `chat` answers messages; without one its pages open and send nothing. */
export async function withMadePage(
  options: {
    more?: Parameters<typeof madeFixture>[0]
    host?: MadeHostOptions
    chat?: Parameters<typeof madeFixture>[2]
    routes?: (app: Hono) => void
  },
  run: (ctx: { f: MadeFixture; page: Page; base: string; errors: string[] }) => Promise<void>,
): Promise<void> {
  const f = await madeFixture(options.more, options.host, options.chat)
  const app = new Hono()
  app.get('/settings/_api/settings', (c) =>
    c.json({
      theme: 'system',
      textSize: 'default',
      models: [{ role: 'chat', label: 'New chats', value: '', profile: 'sol' }],
      profiles: [{ name: 'sol', builtin: true, provider: 'openai', model: 'gpt-6.1-sol', roles: ['chat'] }],
      experimental: { contextPreflight: false },
    }),
  )
  app.get('/settings/_api/writing-voice/edits', (c) => c.json({ edits: [] }))
  options.routes?.(app)
  app.route('/', f.app)
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  let browser
  try {
    browser = await launchSharedBrowser()
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await run({ f, page, base: `http://127.0.0.1:${address.port}`, errors })
  } finally {
    await browser?.close()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    await f.dispose()
  }
}
