// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-made-podcast-e2e_test.ts.
import { writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium, type Locator } from 'playwright'
import { writeWav } from '#lib/podcast/wav.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { madeFixture } from './made/testHelpers.ts'

const TITLE = 'Week 49 in review'
const PARTS = [
  { title: 'Atlas', start: 0 },
  { title: 'Hiring', start: 4 },
  { title: 'Budget', start: 8 },
]
const SECONDS = 12

/** Twelve seconds of a quiet hum: sound a browser will really play. */
function hum(): Uint8Array {
  const rate = 8000
  const bytes = new Uint8Array(SECONDS * rate * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < SECONDS * rate; index++) {
    view.setInt16(index * 2, Math.round(Math.sin((index / rate) * 2 * Math.PI * 220) * 2000), true)
  }
  return writeWav({ bytes, rate })
}

test(
  {
    name: 'Sky Made — a podcast plays from the chat that made it, carries on into the list, and is worked from the docked player',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    let episode = ''
    const f = await madeFixture(async ({ desktop, store }) => {
      episode = path.join(desktop, '2026-12-06_091400_Week-49-in-review.wav')
      await writeFile(episode, hum())
      await store.add({
        kind: 'podcast',
        title: TITLE,
        action: 'created',
        created: '2026-12-06 09:14',
        at: 2,
        ask: 'make me a podcast about my week',
        thread: 'podcast-thread',
        call: 'call-pod',
        paths: [episode],
        seconds: SECONDS,
        parts: PARTS,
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
    // A chat whose tool run recorded an episode, as the thread route tells it.
    const chatOf = (call: string) => ({
      turns: [
        { role: 'user', content: 'make me a podcast about my week' },
        { role: 'assistant', content: 'Done. It runs twelve seconds, with two hosts.' },
      ],
      documents: 0,
      kept: 0,
      busy: false,
      runs: [
        {
          tool: 'ai_podcast',
          callId: call,
          input: { title: TITLE, script: 'A: So, the week?\nB: Atlas shipped.' },
          output: { success: true, path: episode, title: TITLE, seconds: SECONDS, length: '12 s', parts: PARTS },
          at: 1,
          started: 1,
          finished: 2,
          status: 'success',
          lines: [],
        },
      ],
    })
    app.get('/chat/podcast-thread', (c) => c.json(chatOf('call-pod')))
    // The same chat told of a call Sky kept no record for.
    app.get('/chat/podcast-lost', (c) => c.json(chatOf('call-lost')))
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
      const bar = page.getByRole('group', { name: 'Now playing' })
      const details = page.getByRole('complementary', { name: 'Details' })
      const sound = () =>
        page.evaluate(() => {
          // The chat page has a sound element of its own, for voice calls: this is the player's.
          const audio = document.querySelector<HTMLAudioElement>('audio.sky-player-sound')!
          return {
            paused: audio.paused,
            time: audio.currentTime,
            rate: audio.playbackRate,
            src: audio.getAttribute('src'),
          }
        })
      const playing = (past = 0.2) =>
        page.waitForFunction((seconds) => {
          const audio = document.querySelector<HTMLAudioElement>('audio.sky-player-sound')
          return Boolean(audio && !audio.paused && audio.currentTime > seconds)
        }, past)
      const box = async (locator: Locator) => (await locator.boundingBox())!

      // In the chat that made it: the reply carries the episode, playable in place.
      await page.goto(`${base}/thread/podcast-thread`)
      const card = page.locator('.sky-run-podcast')
      await card.waitFor()
      assert({
        given: 'a chat whose tool run recorded a podcast',
        should:
          'show the episode under the run with its length, a way to play it and the way to Sky Made, and no player yet',
        actual: [
          await card.locator('.sky-run-podcast-title').textContent(),
          await card.locator('.sky-run-podcast-kind').textContent(),
          await card.getByRole('button', { name: `Play ${TITLE}` }).count(),
          await card.getByRole('link', { name: 'In Sky Made →' }).getAttribute('href'),
          await bar.count(),
        ],
        expected: [TITLE, 'Podcast, 12 s', 1, '/made?call=call-pod', 0],
      })

      await card.getByRole('button', { name: `Play ${TITLE}` }).click()
      await bar.waitFor()
      await playing()
      const overChat = await box(bar)
      const composer = await box(page.locator('.sky-composer-shell'))
      assert({
        given: 'Play pressed in the chat',
        should: 'play what that call made, show the player above the message box, and turn the control into Pause',
        actual: [
          (await sound()).src,
          await bar.locator('.sky-player-title').textContent(),
          await bar.locator('.sky-player-part').textContent(),
          overChat.y + overChat.height <= composer.y,
          await card.getByRole('button', { name: `Pause ${TITLE}` }).count(),
        ],
        expected: ['/made/_api/call/call-pod', TITLE, 'Atlas', true, 1],
      })

      // Into Sky Made by the player's own title, which turns the page in place: the sound carries on,
      // and the list knows it is the same episode. (A link inside a chat opens a tab of its own.)
      const before = (await sound()).time
      await bar.locator('a.sky-player-text').click()
      await page.waitForFunction((title) => document.title === `sky · Sky Made · ${title}`, TITLE)
      const row = page.locator('.sky-made-row').first()
      await row.getByRole('button', { name: `Pause ${TITLE}` }).waitFor()
      const covers = details.getByRole('list', { name: 'What it covers' })
      const carried = await sound()
      assert({
        given: "the player's title pressed while the episode plays",
        should:
          'keep playing from where it was, list the episode first with its length, and show Pause on its row and in its details',
        actual: [
          !carried.paused && carried.time >= before,
          await row.locator('.sky-made-title').textContent(),
          await row.locator('.sky-made-kind').textContent(),
          await details.getByRole('button', { name: 'Pause', exact: true }).count(),
          await covers.getByRole('button').allTextContents(),
          await bar.count(),
        ],
        expected: [true, TITLE, 'Podcast, 12 s', 1, ['0:00Atlas', '0:04Hiring', '0:08Budget'], 1],
      })

      await covers.getByRole('button', { name: /Budget/ }).click()
      await playing(8)
      await bar.locator('.sky-player-part', { hasText: 'Budget' }).waitFor()
      assert({
        given: 'the last part pressed',
        should: 'jump to where it starts and mark it as the part playing',
        actual: [
          await covers.getByRole('button', { name: /Budget/ }).getAttribute('aria-current'),
          await covers.getByRole('button', { name: /Atlas/ }).getAttribute('aria-current'),
        ],
        expected: ['true', null],
      })

      await bar.getByRole('button', { name: 'Pause', exact: true }).click()
      await row.getByRole('button', { name: `Play ${TITLE}` }).waitFor()
      await bar.getByRole('button', { name: /Change the speed/ }).click()
      await bar.getByRole('slider', { name: 'Position' }).fill('5')
      await bar.locator('.sky-player-part', { hasText: 'Hiring' }).waitFor()
      const paused = await sound()
      assert({
        given: 'Pause, a step up in speed, and the line dragged to five seconds',
        should: 'stay paused at that moment in the second part, at the new speed',
        actual: [
          paused.paused,
          Math.round(paused.time),
          paused.rate,
          await bar.locator('.sky-player-speed').textContent(),
          await bar.locator('.sky-player-time').textContent(),
        ],
        expected: [true, 5, 1.25, '1.25×', '0:05 of 0:12'],
      })

      await details.getByRole('button', { name: 'Play', exact: true }).click()
      await playing(5)
      await bar.getByRole('button', { name: 'Close the player' }).click()
      await bar.waitFor({ state: 'hidden' })
      const closed = await sound()
      assert({
        given: 'the player closed while it plays',
        should: 'stop the sound, put the player away, and offer Play again on the row',
        actual: [closed.paused, closed.src, await row.getByRole('button', { name: `Play ${TITLE}` }).count()],
        expected: [true, null, 1],
      })

      // An episode Sky has no file for: the player says so instead of sitting silent.
      await page.goto(`${base}/thread/podcast-lost`)
      await card.getByRole('button', { name: `Play ${TITLE}` }).click()
      await bar.getByRole('alert').waitFor()
      assert({
        given: 'Play pressed in a chat whose episode Sky kept no record of',
        should: 'say plainly that it could not be played and why, and not show it as playing',
        actual: [
          await bar.getByRole('alert').textContent(),
          await card.getByRole('button', { name: `Play ${TITLE}` }).count(),
        ],
        expected: ['Sky could not play this. Its file may have been moved or deleted.', 1],
      })

      // On a phone the player sits just above the bar and keeps to the essentials.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/made`)
      await row.getByRole('button', { name: `Play ${TITLE}` }).click()
      await bar.waitFor()
      await playing()
      const onPhone = await box(bar)
      const tabs = await box(page.getByRole('navigation', { name: 'Main' }))
      assert({
        given: 'a phone with an episode playing',
        should: 'dock the player just above the bar, with play, the title, the speed and close, and no line or clock',
        actual: [
          onPhone.y + onPhone.height <= tabs.y,
          await bar.locator('.sky-player-track').isVisible(),
          await bar.locator('.sky-player-time').isVisible(),
          await bar.getByRole('button', { name: 'Pause', exact: true }).isVisible(),
          await bar.getByRole('button', { name: /Change the speed/ }).isVisible(),
          errors,
        ],
        expected: [true, false, false, true, true, []],
      })
    } finally {
      await browser?.close()
      server.close()
      await f.dispose()
    }
  },
)
