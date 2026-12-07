// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-made-e2e_test.ts.
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { madeFixture, SHEET } from './made/testHelpers.ts'

test(
  {
    name: 'Sky Made — the list, a thing in full, what is new, and the ways in from the sidebar, a chat and a phone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await madeFixture()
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
    app.route('/', f.app)
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    let browser
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`
      const rows = page.locator('.sky-made-row')
      const details = page.getByRole('complementary', { name: 'Details' })
      const loaded = (selector: string) =>
        page.waitForFunction((css) => {
          const picture = document.querySelector<HTMLImageElement>(css)
          return Boolean(picture?.complete && picture.naturalWidth > 0)
        }, selector)

      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      const made = page.getByRole('link', { name: /Sky Made/ })
      await made.locator('.sky-meta').waitFor()
      assert({
        given: 'Sky Made opened on a notebook with a PDF, an image and a sheet',
        should: 'title the tab, list the three newest first with the words that asked, and mark its row in the sidebar',
        actual: [
          await page.title(),
          await rows.locator('.sky-made-title').allTextContents(),
          await rows.first().locator('.sky-made-ask').textContent(),
          await made.getAttribute('aria-current'),
          await made.locator('.sky-meta').textContent(),
        ],
        expected: [
          'sky · Sky Made',
          ['Atlas board one-pager', 'Beach house invitation', 'Widget-V2 launch budget'],
          '“turn the Q4 numbers into a one-pager for the board”',
          'page',
          '3',
        ],
      })

      await details.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
      await loaded('.sky-made-rail img.sky-made-page')
      assert({
        given: 'a wide screen with nothing picked yet',
        should: "show the newest thing's details: its first page, the ask, where it is kept, and the way to open it",
        actual: [
          await details.getByText('You asked').count(),
          await details.getByText('Saved to the Desktop.').count(),
          await details.getByRole('link', { name: 'Open', exact: true }).getAttribute('href'),
          await details.getByRole('button', { name: 'Show in Finder' }).count(),
        ],
        expected: [1, 1, `/made/_api/file/${encodeURIComponent(f.record.id)}`, 1],
      })

      await page.getByRole('button', { name: /Beach house invitation/ }).click()
      await page.waitForFunction(() => document.title === 'sky · Sky Made · Beach house invitation')
      await loaded('.sky-made-rail .sky-made-preview img')
      assert({
        given: 'the image picked',
        should: 'name it in the address and the tab, show the image, and give its prompt since Sky never heard the ask',
        actual: [
          new URL(page.url()).searchParams.has('item'),
          await details.getByRole('heading', { name: 'Beach house invitation' }).count(),
          await details.getByText('What Sky was asked to make').count(),
          await page.getByRole('button', { name: /Beach house invitation/ }).getAttribute('aria-pressed'),
        ],
        expected: [true, 1, 1, 'true'],
      })

      await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Spreadsheets' }).click()
      const filtered = await rows.locator('.sky-made-title').allTextContents()
      await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'All' }).click()
      assert({
        given: 'the Spreadsheets filter, then All again',
        should: 'show the sheet alone, then all three',
        actual: [filtered, await rows.count()],
        expected: [['Widget-V2 launch budget'], 3],
      })

      await page.evaluate(() => localStorage.setItem('sky-made-seen', '2026-12-05 09:30'))
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      const fresh = await page.getByRole('img', { name: 'New' }).count()
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      assert({
        given: 'a browser that last saw the image, opening the page twice',
        should: 'mark the PDF made since as new on the first visit, and nothing on the second',
        actual: [fresh, await page.getByRole('img', { name: 'New' }).count()],
        expected: [1, 0],
      })

      await page.goto(`${base}/made?call=call-1`)
      await page.waitForFunction(() => document.title === 'sky · Sky Made · Atlas board one-pager')
      assert({
        given: "the address a chat's run points with: the tool call that made the thing",
        should: 'open the page on that thing',
        actual: await details.getByRole('heading', { name: 'Atlas board one-pager' }).count(),
        expected: 1,
      })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      const chatTab = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Chat', exact: true })
      const tab = await chatTab.getAttribute('aria-current')
      await page.getByRole('button', { name: /Widget-V2 launch budget/ }).click()
      const sheet = page.getByRole('dialog')
      await sheet.getByRole('heading', { name: 'Widget-V2 launch budget' }).waitFor()
      const opens = await sheet.getByRole('link', { name: 'Open in Google Sheets' }).getAttribute('href')
      const finder = await sheet.getByRole('button', { name: 'Show in Finder' }).count()
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      assert({
        given: 'a phone, where a thing is picked and then put away',
        should:
          'mark Chat in the bar, open the details as a sheet with the way to Google and no Finder, and return to the list',
        actual: [tab, opens, finder, new URL(page.url()).search],
        expected: ['page', SHEET, 0, ''],
      })

      await page.goto(`${base}/thread/11111111-1111-4111-8111-111111111111`)
      const row = page.getByRole('link', { name: /Sky Made/ })
      await row.waitFor()
      const holds = await row.locator('.sky-list-value').textContent()
      await row.click()
      await page.waitForFunction(() => document.title === 'sky · Sky Made')
      assert({
        given: "the phone's Chat page",
        should: 'lead with a Sky Made row that says how much it holds and opens the page in place',
        actual: [holds, new URL(page.url()).pathname, errors],
        expected: ['3', '/made', []],
      })
    } finally {
      await browser?.close()
      server.close()
      await f.dispose()
    }
  },
)
