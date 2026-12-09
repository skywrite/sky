// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-made-delete-e2e_test.ts.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { writeWav } from '#lib/podcast/wav.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { madeFixture } from './made/testHelpers.ts'

const EPISODE = '2026-12-06_091400_Week-49-in-review.wav'

/** Six seconds of a quiet hum: sound a browser will really play. */
function hum(): Uint8Array {
  const rate = 8000
  const bytes = new Uint8Array(6 * rate * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < 6 * rate; index++) {
    view.setInt16(index * 2, Math.round(Math.sin((index / rate) * 2 * Math.PI * 220) * 2000), true)
  }
  return writeWav({ bytes, rate })
}

test(
  {
    name: 'Sky Made — a thing kept with its day links to its chat, copies to the Desktop, and is deleted with an Undo',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    let episode = ''
    const f = await madeFixture(async ({ attachments, store }) => {
      episode = path.join(attachments, '2026/12/06/sky-made', EPISODE)
      await mkdir(path.dirname(episode), { recursive: true })
      await writeFile(episode, hum())
      await store.add({
        kind: 'podcast',
        title: 'Week 49 in review',
        action: 'created',
        created: '2026-12-06 09:14',
        at: 2,
        ask: 'make me a podcast about my week',
        thread: 'thread-2',
        call: 'call-2',
        paths: [episode],
        seconds: 6,
        tool: 'ai_podcast',
      })
    })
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
      const titles = () => rows.locator('.sky-made-title').allTextContents()
      const details = page.getByRole('complementary', { name: 'Details' })
      const notice = page.locator('.sky-made > .sky-doc-undo')
      const bar = page.getByRole('group', { name: 'Now playing' })

      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      await details.getByRole('heading', { name: 'Week 49 in review' }).waitFor()
      const dayFiles = details.getByRole('link', { name: "Open the day's files" })
      assert({
        given: 'an episode kept in its day’s Sky Made folder',
        should: 'say whose files it is with, lead to that folder, and offer the Finder, a Desktop copy and Delete',
        actual: [
          await details.getByText("Saved to today's files.").count(),
          await dayFiles.getAttribute('href'),
          await details.getByRole('button', { name: 'Show in Finder' }).count(),
          await details.getByRole('button', { name: 'Copy to the Desktop' }).count(),
          await details.getByRole('button', { name: 'Delete', exact: true }).count(),
        ],
        expected: [1, '/2026-12-06/files/sky-made', 1, 1, 1],
      })

      await details.getByRole('button', { name: 'Copy to the Desktop' }).click()
      await details.getByText(`Copied to the Desktop as ${EPISODE}.`).waitFor()
      assert({
        given: 'Copy to the Desktop pressed',
        should: 'put a copy on the Desktop and leave the episode with its day',
        actual: [
          (await readdir(f.desktop)).includes(EPISODE),
          (await readdir(path.dirname(episode))).includes(EPISODE),
        ],
        expected: [true, true],
      })

      // The PDF's chat was saved and is still there: the way back to it is offered.
      await page.getByRole('button', { name: /Atlas board one-pager/ }).click()
      await details.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
      const chatLink = details.getByRole('link', { name: 'Open the chat' })
      assert({
        given: 'a PDF on the Desktop whose chat was saved',
        should: 'link back to the saved chat, and offer no Desktop copy of what is already there',
        actual: [
          (await chatLink.getAttribute('href'))?.includes('08-40_chat_Board-one-pager'),
          await details.getByText('Saved to the Desktop.').count(),
          await details.getByRole('button', { name: 'Copy to the Desktop' }).count(),
        ],
        expected: [true, 1, 0],
      })

      // Deleting what is playing: the sound stops, the file goes to the Trash, and Undo is offered.
      await rows.first().getByRole('button', { name: 'Play Week 49 in review' }).click()
      await bar.waitFor()
      await page.getByRole('button', { name: /Week 49 in review.*Podcast/s }).click()
      await details.getByRole('heading', { name: 'Week 49 in review' }).waitFor()
      await details.getByRole('button', { name: 'Delete', exact: true }).click()
      await notice.waitFor()
      await bar.waitFor({ state: 'hidden' })
      assert({
        given: 'Delete pressed on the episode while it plays',
        should:
          'say it went to the Trash with an Undo, stop the player, list it no more, and move the file out of its day',
        actual: [
          await notice.locator('.sky-undo-text').textContent(),
          await notice.getByRole('button', { name: 'Undo' }).count(),
          await titles(),
          await readdir(f.trash),
          await readdir(path.dirname(episode)),
          new URL(page.url()).search,
        ],
        expected: [
          'Moved “Week 49 in review” to the Trash',
          1,
          ['Atlas board one-pager', 'Beach house invitation', 'Widget-V2 launch budget'],
          [EPISODE],
          [],
          '',
        ],
      })

      await notice.getByRole('button', { name: 'Undo' }).click()
      await rows.filter({ hasText: 'Week 49 in review' }).waitFor()
      assert({
        given: 'Undo pressed',
        should: 'put the episode back in its day and on the list, and take the notice away',
        actual: [await titles(), await readdir(path.dirname(episode)), await notice.count()],
        expected: [
          ['Week 49 in review', 'Atlas board one-pager', 'Beach house invitation', 'Widget-V2 launch budget'],
          [EPISODE],
          0,
        ],
      })

      // From the list itself: a hover shows an × after the title, and it deletes without opening the thing.
      const beach = rows.filter({ hasText: 'Beach house invitation' })
      const cross = beach.getByRole('button', { name: 'Move to the Trash' })
      const opacity = () => cross.evaluate((element) => getComputedStyle(element).opacity)
      const hidden = await opacity()
      await beach.hover()
      await page.waitForFunction((element) => getComputedStyle(element!).opacity === '1', await cross.elementHandle())
      await cross.click()
      await notice.locator('.sky-undo-text', { hasText: 'Beach house invitation' }).waitFor()
      assert({
        given: 'the × that a hover shows after a row’s title, pressed while another thing’s details are open',
        should:
          'be hidden until the hover, move that row’s file to the Trash with an Undo, and leave the open details as they were',
        actual: [
          hidden,
          await notice.locator('.sky-undo-text').textContent(),
          await notice.getByRole('button', { name: 'Undo' }).count(),
          await titles(),
          (await readdir(f.trash)).includes('beach-house-invitation.png'),
          await details.getByRole('heading', { name: 'Week 49 in review' }).count(),
        ],
        expected: [
          '0',
          'Moved “Beach house invitation” to the Trash',
          1,
          ['Week 49 in review', 'Atlas board one-pager', 'Widget-V2 launch budget'],
          true,
          1,
        ],
      })
      await notice.getByRole('button', { name: 'Undo' }).click()
      await rows.filter({ hasText: 'Beach house invitation' }).waitFor()

      // A thing that lives in Google only leaves the list, and the notice says so.
      await page.getByRole('button', { name: /Widget-V2 launch budget/ }).click()
      await details.getByRole('heading', { name: 'Widget-V2 launch budget' }).waitFor()
      const remove = details.getByRole('button', { name: 'Remove from Sky Made' })
      const offered = [await remove.count(), await details.getByRole('button', { name: 'Delete', exact: true }).count()]
      await remove.click()
      await notice.waitFor()
      assert({
        given: 'a sheet that lives in Google, taken off the list',
        should: 'offer Remove in place of Delete, say the sheet itself is still in Google Sheets, and list it no more',
        actual: [offered, await notice.locator('.sky-undo-text').textContent(), (await titles()).length],
        expected: [[1, 0], 'Removed “Widget-V2 launch budget” from Sky Made. It is still in Google Sheets.', 3],
      })

      // The saved chat deleted since: no link that would lead nowhere.
      await rm(f.filedChat)
      await page.waitForTimeout(1700)
      await page.goto(`${base}/made?call=call-1`)
      await details.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
      assert({
        given: 'the PDF once its saved chat has been deleted',
        should: 'say the chat was deleted and offer no link to it',
        actual: [
          await details.getByText('The chat it came from was deleted.').count(),
          await details.getByRole('link', { name: 'Open the chat' }).count(),
        ],
        expected: [1, 0],
      })

      // On a phone the details are a sheet: Delete is there, the Mac's own actions are not.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/made`)
      await rows.first().waitFor()
      await page.getByRole('button', { name: /Atlas board one-pager/ }).click()
      const sheet = page.getByRole('dialog')
      await sheet.getByRole('heading', { name: 'Atlas board one-pager' }).waitFor()
      const onPhone = [
        await sheet.getByRole('button', { name: 'Show in Finder' }).count(),
        await sheet.getByRole('button', { name: 'Copy to the Desktop' }).count(),
      ]
      await sheet.getByRole('button', { name: 'Delete', exact: true }).click()
      await notice.waitFor()
      await sheet.waitFor({ state: 'hidden' })
      assert({
        given: 'a phone, where the PDF is deleted from its sheet',
        should:
          'offer neither the Finder nor a Desktop copy, close the sheet, say where the PDF went, and report no page error',
        actual: [
          onPhone,
          await notice.locator('.sky-undo-text').textContent(),
          (await readdir(f.trash)).includes('atlas-board-one-pager.pdf'),
          errors,
        ],
        expected: [[0, 0], 'Moved “Atlas board one-pager” to the Trash', true, []],
      })
    } finally {
      await browser?.close()
      server.close()
      await f.dispose()
    }
  },
)
