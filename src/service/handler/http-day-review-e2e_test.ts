import { appendFile, mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { reviewFixture, REVIEW_DAY, REVIEW_TODAY } from './day/review/testFixture.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'

test(
  {
    name: 'Today follows the background start and morning review resumes saved choices on desktop and phone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    const f = await reviewFixture()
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
    let browser
    try {
      await appendFile(f.file(REVIEW_DAY), '\n## Most Important\n\n- Draft the Widget proposal\n')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test server port.')
      const origin = `http://127.0.0.1:${address.port}`
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      await page.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      page.setDefaultTimeout(15000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(origin)
      const dialog = page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` })
      await page.waitForFunction(() => document.title === 'sky · Monday, June 17, 2030 · Day record')
      await f.startWhileAway()
      await f.waitFor((view) => view.start?.status === 'done')
      await page.waitForFunction(() => document.title === 'sky · Tuesday, June 18, 2030 · Day record', undefined, {
        timeout: 25000,
      })
      assert({
        given: 'Today open while the machine is idle',
        should: 'move Today and its title before showing a review',
        actual: await dialog.count(),
        expected: 0,
      })
      await f.returnFromIdle()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await dialog.waitFor()
      await dialog.getByRole('heading', { name: 'How did your Most Importants go?' }).waitFor()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Most important`, REVIEW_DAY)
      const shots = env.get('SKY_REVIEW_SCREENSHOTS')
      if (shots) {
        await mkdir(shots, { recursive: true })
        await page.screenshot({ path: path.join(shots, 'most-important.png'), fullPage: true })
      }
      await dialog.getByRole('button', { name: 'Add outcome' }).click()
      await dialog.getByRole('textbox', { name: 'What happened?' }).fill('The first draft is ready.')
      await f.waitFor((view) =>
        Object.values(view.drafts).some((draft) => draft.outcome === 'The first draft is ready.'),
      )
      await page.reload()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Most important`, REVIEW_DAY)
      await dialog.getByRole('button', { name: 'Save outcome' }).click()
      await dialog.getByText('Outcome: The first draft is ready.').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      if (shots) await page.screenshot({ path: path.join(shots, 'most-important-phone.png'), fullPage: true })
      await dialog.getByRole('button', { name: 'Copy to today', exact: true }).click()
      await dialog.getByRole('link', { name: `Copied to ${REVIEW_TODAY}` }).waitFor()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await page.setViewportSize({ width: 1440, height: 1100 })
      await dialog.getByRole('heading', { name: 'Did you do these?' }).waitFor()
      if (shots) await page.screenshot({ path: path.join(shots, 'desktop.png'), fullPage: true })
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Streaks`, REVIEW_DAY)
      assert({
        given: 'the Streaks step after reviewing the Most Important',
        should: 'focus on streaks while later decisions stay out of the way',
        actual: [
          await dialog.getByRole('heading', { name: 'Did you do these?' }).count(),
          await dialog.getByRole('textbox').count(),
          await dialog.getByText('Water the plants').count(),
        ],
        expected: [1, 0, 0],
      })
      await dialog.getByRole('button', { name: 'Done', exact: true }).click()
      await dialog.getByRole('button', { name: 'Done', exact: true }).waitFor({ state: 'detached' })
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'hours', exact: true }).fill('3.25')
      await dialog.getByRole('button', { name: 'Back', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Did you do these?' }).waitFor()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      assert({
        given: 'Back and Continue before the next poll',
        should: 'retain the typed value',
        actual: await dialog.getByRole('textbox', { name: 'hours', exact: true }).inputValue(),
        expected: '3.25',
      })
      await f.waitFor((view) => Object.values(view.drafts).some((draft) => draft.hours === '3.25'))
      await dialog.getByRole('button', { name: 'Close for now' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.reload()
      await page.getByRole('button', { name: 'Review yesterday', exact: true }).click()
      await dialog.waitFor()
      await dialog.getByRole('textbox', { name: 'hours', exact: true }).waitFor()
      assert({
        given: 'close and reload',
        should: 'resume the saved step with its unfinished tracking draft',
        actual: [await dialog.getByRole('textbox', { name: 'hours', exact: true }).inputValue(), (await f.view()).step],
        expected: ['3.25', 'tracking'],
      })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` }).waitFor()
      if (shots) await page.screenshot({ path: path.join(shots, 'phone.png'), fullPage: true })
      await dialog.getByRole('button', { name: `Save for ${REVIEW_DAY}` }).click()
      await dialog.getByRole('button', { name: `Save for ${REVIEW_DAY}` }).waitFor({ state: 'detached' })
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Anything worth keeping?' }).waitFor()
      await dialog.getByRole('button', { name: 'Skip this step' }).click()
      await dialog.getByRole('heading', { name: 'What’s coming with you?' }).waitFor()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Todos`, REVIEW_DAY)
      const todos = dialog.getByRole('region', { name: 'Todos' })
      assert({
        given: 'to-dos and a reminder waiting',
        should: 'show the to-dos alone, offering to copy them',
        actual: [
          await todos.locator('.sky-review-item').count(),
          await dialog.getByRole('button', { name: 'Copy to today (2)' }).count(),
          await dialog.getByText('Water the plants').count(),
        ],
        expected: [2, 1, 0],
      })
      await todos.getByRole('button', { name: 'Done', exact: true }).first().click()
      await dialog.getByRole('button', { name: 'Copy to today (1)' }).click()
      await dialog.getByRole('button', { name: 'Copy to today (1)' }).waitFor({ state: 'detached' })
      const [reviewed, nextDay] = [await f.readDay(REVIEW_DAY), await f.readDay(REVIEW_TODAY)]
      assert({
        given: 'one to-do marked done and the other copied to today with reminder auto-rollover enabled',
        should:
          'strike the first, keep the copied one unfinished, omit the Reminders step, and leave past reminders untouched',
        actual: [
          reviewed.includes('- ~~Review Atlas outline~~\n  Keep the attached notes.'),
          reviewed.includes('- Review Atlas outline\n  Keep this separate copy.'),
          reviewed.includes('Water the plants'),
          nextDay.includes('- Review Atlas outline\n  Keep this separate copy.'),
          nextDay.includes('Keep the attached notes.'),
          await dialog.getByRole('button', { name: /^Reminders/ }).count(),
        ],
        expected: [true, true, true, true, false, 0],
      })
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Keep the conversation going' }).waitFor()
      if (shots) await page.screenshot({ path: path.join(shots, 'continuing-chats-phone.png'), fullPage: true })
      await dialog
        .locator('.sky-review-item')
        .filter({ hasText: 'Widget questions' })
        .getByRole('button', { name: 'Save & close' })
        .click()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      assert({
        given: 'one continuing chat kept open',
        should: 'allow summary without closing the remaining conversation',
        actual: f.chats.map((chat) => chat.title),
        expected: ['Atlas planning'],
      })
      if (shots) await page.screenshot({ path: path.join(shots, 'summary-phone.png'), fullPage: true })
      await dialog.getByRole('button', { name: 'Back', exact: true }).click()
      await dialog.getByRole('heading', { name: 'Keep the conversation going' }).waitFor()
      await dialog.getByRole('button', { name: /^Meetings/ }).click()
      await dialog.locator('summary', { hasText: '1 handled or skipped' }).click()
      await dialog.getByRole('button', { name: 'Review again' }).click()
      await dialog.getByRole('button', { name: 'Import notes' }).waitFor()
      await dialog.getByRole('button', { name: 'Skip this step' }).click()
      await dialog.getByRole('heading', { name: 'What’s coming with you?' }).waitFor()
      await dialog.getByRole('button', { name: /^Summary/ }).click()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      await dialog.getByRole('button', { name: 'Read summary' }).click()
      await page.waitForURL(`**/${REVIEW_DAY}?view=summary`)
      // The summary view keeps no status line; the day record's offers the closed review.
      await page.goto(`${origin}/${REVIEW_DAY}?view=record`)
      await page.getByRole('button', { name: 'Open review', exact: true }).click()
      await dialog.waitFor()
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      assert({
        given: 'completed review reopened from the original day',
        should: 'preserve choices, the single background start, and one summary',
        actual: [
          await dialog.getByRole('button', { name: / to today/ }).count(),
          f.calls.filter((c) => ['start', 'end', 'summary'].includes(c)),
          errors,
        ],
        expected: [0, ['start', 'summary'], []],
      })
      await dialog.getByRole('button', { name: 'Close for now' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.goto(`${origin}/${REVIEW_DAY}?review=${REVIEW_DAY}`)
      await dialog.getByRole('button', { name: 'Read summary' }).waitFor()
      await page.goBack()
      await dialog.waitFor({ state: 'detached' })
      await page.goForward()
      await dialog.waitFor()
      await page.waitForFunction((day) => document.title === `sky · Review ${day} · Summary`, REVIEW_DAY)
      await dialog.getByRole('button', { name: 'Close for now' }).click()
      await page.waitForFunction(() => !document.title.includes('Review'))
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await f.dispose()
    }
  },
)

test(
  {
    name: 'morning review shows in every open tab until the person acts on it in one of them',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    const f = await reviewFixture()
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
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test server port.')
      const origin = `http://127.0.0.1:${address.port}`
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
      await context.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
      )
      const pauses: string[] = []
      context.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith(`/${REVIEW_DAY}/close`)) pauses.push(request.url())
      })
      const tab = async () => {
        const page = await context.newPage()
        page.setDefaultTimeout(15000)
        const status = page.waitForResponse((response) => response.url().endsWith('/day-review/_api/status'))
        await page.goto(origin)
        return {
          page,
          pending: ((await (await status).json()) as { pending: string | null }).pending,
          dialog: page.getByRole('dialog', { name: `Review ${REVIEW_DAY}` }),
        }
      }
      await f.startWhileAway()
      await f.returnFromIdle()
      const first = await tab()
      await first.dialog.waitFor()
      const second = await tab()
      await second.dialog.waitFor()
      await first.page.bringToFront()
      await first.page.reload()
      await first.dialog.waitFor()
      await second.page.bringToFront()
      const acknowledged = second.page.waitForResponse((response) =>
        response.url().endsWith(`/${REVIEW_DAY}/acknowledge`),
      )
      await second.dialog.getByRole('button', { name: 'Skip this step' }).click()
      await acknowledged
      await second.dialog.getByRole('heading', { name: 'Fill in the missing pieces' }).waitFor()
      await first.page.bringToFront()
      await first.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await first.dialog.waitFor({ state: 'detached' })
      const later = await tab()
      assert({
        given: 'the review shown in two tabs, one reloaded, then a choice made in the other',
        should:
          'keep it where the person acted, withdraw it elsewhere without pausing it, and not show it in a new tab',
        actual: [
          new URL(second.page.url()).searchParams.get('review'),
          await second.dialog.count(),
          pauses,
          (await f.view()).paused,
          later.pending,
          await later.dialog.count(),
        ],
        expected: [REVIEW_DAY, 1, [], false, null, 0],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await f.dispose()
    }
  },
)
