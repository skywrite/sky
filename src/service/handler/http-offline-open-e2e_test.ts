import { readFile } from 'node:fs/promises'
import * as net from 'node:net'
import type { Page } from 'playwright'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { WORKER_URL } from '../../web/client/offline/register.ts'
import { SILENT_MS } from '../../web/client/offline/savedApp.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2030-04-08')
const TODO = 'Review the Atlas outline'
const fixture = {
  initialMarkdown: `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- ${TODO}\n`,
  tempPrefix: 'sky-offline-open-',
  file: `time/${dayFile(DAY)}`,
  day: true,
  now: new ZonedDateTime(`${DAY.ymd}T10:00:00`, 'UTC'),
}

/**
 * The network between a phone and the Mac, as one address in front of the app's own: connections
 * pass through, are refused (no connection at all), or are taken and never answered (a Mac asleep).
 */
async function linkTo(appOrigin: string) {
  const app = new URL(appOrigin)
  let state: 'up' | 'down' | 'silent' = 'up'
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    if (state === 'down') return void socket.destroy()
    if (state === 'silent') return
    const upstream = net.connect(Number(app.port), app.hostname)
    sockets.add(upstream)
    upstream.on('close', () => sockets.delete(upstream))
    upstream.on('error', () => socket.destroy())
    socket.pipe(upstream).pipe(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const drop = () => sockets.forEach((socket) => socket.destroy())
  return {
    origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    /** Open connections end with each change, so nothing rides a connection made in the earlier state. */
    set(next: typeof state) {
      state = next
      drop()
    },
    async close() {
      drop()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/** The frame every page shares, drawn with the app's own stylesheet. */
async function frameShown(page: Page): Promise<boolean> {
  await page.locator('.sky-app nav.sky-side').waitFor({ state: 'attached' })
  return page.evaluate(() =>
    [...document.styleSheets].some((sheet) => sheet.href?.endsWith('/_assets/main.css') && sheet.cssRules.length > 0),
  )
}

/**
 * The page starts its worker only when opened from another device. This browser is on the app's own
 * machine, so a test starts the same worker itself, and waits until the app and the open day are saved.
 */
async function startWorker(page: Page): Promise<void> {
  await page.evaluate(async (url) => {
    await navigator.serviceWorker.register(url)
    await navigator.serviceWorker.ready
  }, WORKER_URL)
}

test({ name: 'the app opens from its saved copy while the Mac is out of reach', timeout: 60000 }, async (t) => {
  await runWysiwygE2e(t, fixture, async ({ page, origin }) => {
    const link = await linkTo(origin)
    try {
      await page.goto(`${link.origin}/`)
      await page.getByText(TODO, { exact: true }).waitFor()
      await startWorker(page)

      link.set('down')
      await page.reload()
      await page.getByText(TODO, { exact: true }).waitFor()
      assert({
        given: 'no connection to the Mac, on the start page',
        should: 'open the app from its saved copy, on the open day as last saved',
        actual: [await frameShown(page), await page.title()],
        expected: [true, 'sky · Monday, April 8, 2030 · Day record'],
      })

      await page.goto(`${link.origin}/${DAY.ymd}`)
      assert({
        given: 'no connection to the Mac, on a page this device never read',
        should: 'open that page from the same saved app, at its own address, with nothing to show yet',
        actual: [await frameShown(page), await page.title(), page.url(), await page.getByText(TODO).count()],
        expected: [true, `sky · ${DAY.ymd}`, `${link.origin}/${DAY.ymd}`, 0],
      })

      link.set('silent')
      const asked = performance.now()
      await page.goto(`${link.origin}/`)
      const shown = await frameShown(page)
      const waited = performance.now() - asked
      assert({
        given: 'a Mac that takes the connection and never answers',
        should: 'give it the silence limit to answer, then open the saved copy',
        actual: [shown, waited >= SILENT_MS - 100, waited < 20000],
        expected: [true, true, true],
      })

      link.set('up')
      await page.reload()
      await page.getByText(TODO, { exact: true }).waitFor()
      assert({
        given: 'the Mac in reach again',
        should: 'open the app and the day from the Mac',
        actual: [await frameShown(page), await page.locator('[data-out-of-reach]').count()],
        expected: [true, 0],
      })
    } finally {
      await link.close()
    }
  })
})

test(
  { name: 'Today shows the day as last saved, read-only, until the Mac answers again', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(t, fixture, async ({ page, origin, file }) => {
      const link = await linkTo(origin)
      try {
        await page.goto(`${link.origin}/`)
        const tick = page
          .locator('.sky-prow')
          .filter({ hasText: TODO })
          .getByRole('button', { name: 'Mark done', exact: true })
        const add = page.getByText('Add a to-do', { exact: true })
        await tick.waitFor()
        await add.waitFor()
        await startWorker(page)

        link.set('down')
        await page.reload()
        await page.getByText(TODO, { exact: true }).waitFor()
        const line = page.locator('.sky-day-statusline[data-out-of-reach]')
        assert({
          given: 'no connection to the Mac, on Today',
          should: 'show the day as last saved, say so with the time the Mac gave it, and offer no way to change it',
          actual: [(await line.innerText()).replace(/\s+/g, ' '), await tick.count(), await add.count()],
          expected: ['Can’t reach your Mac · saved 2030-04-08 10:00', 0, 0],
        })

        // No reload: the page hears the Mac again by itself.
        link.set('up')
        await line.waitFor({ state: 'detached', timeout: 30000 })
        const saved = page.waitForResponse(
          (response) => response.url() === `${link.origin}/day/${DAY.ymd}/item` && response.ok(),
        )
        await tick.click()
        await saved
        assert({
          given: 'the Mac in reach again, on the same page',
          should: 'drop the line and take a tick that lands in the day file',
          actual: (await readFile(file, 'utf8')).includes(`~~${TODO}~~`),
          expected: true,
        })
      } finally {
        await link.close()
      }
    })
  },
)
