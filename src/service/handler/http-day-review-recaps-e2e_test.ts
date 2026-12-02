import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { reviewFixture, REVIEW_DAY } from './day/review/testFixture.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'

test(
  {
    name: 'a missing recap holds the summary and an empty recap can be rerun when activity arrives',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    const f = await reviewFixture()
    const saved = new Set(['codex', 'claude-code'])
    let pushed = false
    f.runtime.recaps = async () =>
      ['slack', 'github', 'codex', 'claude-code'].map((id) => ({
        id,
        title: id === 'github' ? 'GitHub recap' : `${id} recap`,
        saved: saved.has(id),
      }))
    const recap = f.runtime.recap
    f.runtime.recap = async (id, day) => {
      const message = await recap(id, day)
      if (id === 'github' && !pushed) return 'Nothing to recap for this day.'
      saved.add(id)
      return message
    }
    const app = new Hono()
    app.route('/day-review/_api', f.app)
    app.route(
      '/',
      createTestHttpApp([f.timeDir], {
        now: f.now,
        userDataDir: path.join(f.root, '.state'),
        chat: {
          timeDir: f.timeDir,
          createSession: async () => {
            throw new Error('No model in this fixture.')
          },
        },
        week: f.dayOptions.commands,
        tracking: { store: f.tracking },
        streaks: { store: f.streaks },
      }),
    )
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const screenshots = env.get('SKY_REVIEW_RECAPS_SCREENSHOTS')
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test server port.')
      const origin = `http://127.0.0.1:${address.port}`
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1440, height: 1400 } })
      await page.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      page.setDefaultTimeout(15000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await f.startWhileAway()
      await f.returnFromIdle()
      await page.goto(origin)
      const dialog = page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` })
      await dialog.waitFor()
      for (const heading of [
        'Did you do these?',
        'Fill in the missing pieces',
        'Anything worth keeping?',
        'What’s coming with you?',
        'Keep the conversation going',
      ]) {
        await dialog.getByRole('heading', { name: heading }).waitFor()
        await dialog.getByRole('button', { name: /^(Skip this step|Continue)$/ }).click()
      }
      await dialog.getByRole('heading', { name: 'Some recaps aren’t ready' }).waitFor()
      const held = {
        summary: (await f.view()).summary.status,
        missing: await dialog.getByText('Missing', { exact: true }).count(),
        calls: f.calls.filter((call) => call !== 'start'),
      }
      if (screenshots)
        await page.screenshot({ path: path.join(screenshots, 'recaps-held.png'), animations: 'disabled' })
      await dialog.getByRole('button', { name: 'Run missing recaps (2)' }).click()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      if (screenshots) await page.screenshot({ path: path.join(screenshots, 'recaps-run.png'), animations: 'disabled' })
      assert({
        given: 'the Slack and GitHub recaps missing, then Run missing recaps',
        should: 'save the Slack recap and check GitHub for activity before writing the summary',
        actual: [held, f.calls.filter((call) => call !== 'start'), errors],
        expected: [{ summary: 'waiting', missing: 2, calls: [] }, ['slack', 'github', 'summary'], []],
      })

      const github = dialog.locator('.sky-review-job').filter({ hasText: 'GitHub recap' })
      await github.getByText('Nothing to recap for this day.').waitFor()
      pushed = true
      await github.getByRole('button', { name: 'Rerun GitHub recap' }).click()
      await github.getByText('Ready', { exact: true }).waitFor()
      assert({
        given: 'a push after the first GitHub recap found no activity',
        should: 'rerun just GitHub for the reviewed day and keep the summary available',
        actual: [
          f.calls.filter((call) => call !== 'start'),
          await dialog.getByRole('button', { name: 'Read summary' }).count(),
          await page.title(),
          errors,
        ],
        expected: [['slack', 'github', 'summary', 'github'], 1, `sky · Review ${REVIEW_DAY} · Summary`, []],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await f.dispose()
    }
  },
)
