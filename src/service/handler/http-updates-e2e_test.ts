import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { FinishedUpdate } from '#lib/upgrade/updateLog.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const build = (letter: string) => letter.repeat(40)
const update = (at: string, next: Partial<FinishedUpdate>): FinishedUpdate => ({
  id: at,
  at: Instant.from(at).epochMilliseconds,
  from: build('a'),
  to: build('b'),
  files: 1,
  migration: { notes: 0, changes: [] },
  ...next,
})

const finished: FinishedUpdate[] = [
  update('2030-01-16T18:00:00Z', {
    from: build('d'),
    to: build('e'),
    files: 119,
    news: ['Document quotes in project decisions', 'Goals and progress on each project', 'Shared PDF and Word files'],
    migration: {
      notes: 11,
      inspector: 'pi',
      changes: [
        { kind: 'move', from: 'streaks', to: 'habits' },
        { kind: 'key', from: 'Done', to: 'Outcome' },
      ],
    },
  }),
  update('2030-01-16T11:38:00Z', { files: 84, news: ['Repair of failed updates, off by default'] }),
  update('2030-01-15T23:40:00Z', { to: build('a'), files: 0, migration: { notes: 0, changes: [], inspector: 'pi' } }),
  update('2030-01-15T23:13:00Z', { news: ['Decision list that stays current'], migration: 'off' }),
  update('2030-01-12T14:51:00Z', {
    files: 181,
    news: ['Spreadsheet formulas, not just numbers', 'Terminal jobs, including software installs'],
    migration: 'off',
  }),
]

test(
  {
    name: 'An agent lists what its updates brought, and the owner’s Sky sends that address to About Sky',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-updates-browser-'))
    let agent = true
    let updates: FinishedUpdate[] = finished
    const agents = {
      identity: () => (agent ? { name: 'Studio', role: 'Editor', key: '_self' } : undefined),
      list: async () => ({ agents: [], available: false, timezone: 'UTC' }),
    } as unknown as AgentsHost
    const app = new Hono()
    app.get('/settings/_api/updates/log', (c) => c.json({ updates }))
    app.route('/', createTestHttpApp([path.join(root, 'time')], { agents }))
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    const base = `http://127.0.0.1:${address.port}`
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: 'UTC' })
      page.setDefaultTimeout(10000)
      await page.clock.install({ time: '2030-01-16T18:30:00Z' })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const main = page.locator('.sky-main')
      const nav = page.locator('.sky-settings-nav')

      await page.goto(`${base}/settings`)
      await nav.getByRole('button', { name: 'Updates', exact: true }).click()
      await main.getByText('Shared PDF and Word files').waitFor()
      const rows = await main
        .locator('tbody tr')
        .evaluateAll((all) =>
          all.map((row) =>
            [...row.children].map((cell) =>
              [...(cell.querySelectorAll('li').length ? cell.querySelectorAll('li') : [cell])].map(
                (e) => e.textContent,
              ),
            ),
          ),
        )
      const link = main.getByRole('link', { name: '119 files' })
      const opened = [
        await page.title(),
        new URL(page.url()).pathname,
        await nav.locator('button').first().textContent(),
        await nav.locator('button').nth(1).textContent(),
        await link.getAttribute('href'),
        await main.locator('.sky-scroll').getByRole('button').count(),
      ]
      await maybeScreenshot(page, 'updates.png')
      assert({
        given: 'an agent with updates from three days, opened from the Settings list',
        should: 'name each day once and show what is new, the notebook changes and the size of the code change',
        actual: [opened, rows],
        expected: [
          [
            'sky · Updates',
            '/settings/updates',
            'Appearance',
            'Updates',
            `https://github.com/skywrite/sky/compare/${build('d')}...${build('e')}`,
            0,
          ],
          [
            [
              ['Today'],
              ['18:00'],
              [
                'Document quotes in project decisions',
                'Goals and progress on each project',
                'Shared PDF and Word files',
              ],
              ['“streaks” moved to “habits”', '“Done” is now “Outcome”', '11 notes', 'Pi inspected the code'],
              ['119 files'],
            ],
            [['11:38'], ['Repair of failed updates, off by default'], ['Nothing to change'], ['84 files']],
            [['Yesterday'], ['23:40'], ['Notebook check'], ['Pi inspected the code. No changes needed.'], ['']],
            [['23:13'], ['Decision list that stays current'], ['Notebook changes are off'], ['1 file']],
            [
              ['Saturday'],
              ['14:51'],
              ['Spreadsheet formulas, not just numbers', 'Terminal jobs, including software installs'],
              ['Notebook changes are off'],
              ['181 files'],
            ],
          ],
        ],
      })

      await page.goto(`${base}/settings/about`)
      await main.getByRole('link', { name: 'See updates' }).click()
      await main.getByText('Shared PDF and Word files').waitFor()
      assert({
        given: 'the link to the updates in an agent’s About Sky',
        should: 'open the list',
        actual: [await page.title(), new URL(page.url()).pathname],
        expected: ['sky · Updates', '/settings/updates'],
      })

      // A new update appears by itself: first while a model reads it, then with its description.
      updates = [update('2030-01-16T18:29:00Z', { files: 7, migration: 'off' }), ...finished]
      await page.clock.runFor(61_000)
      await main.getByText('Reading the changes…').waitFor()
      updates = [{ ...updates[0]!, failures: 1 }, ...finished]
      await page.clock.runFor(6000)
      await main.getByText('No description yet', { exact: true }).waitFor()
      const help = await main.getByRole('link', { name: 'Check the model' }).getAttribute('href')
      await maybeScreenshot(page, 'updates-waiting.png')
      updates = [{ ...updates[0]!, failures: undefined, news: ['Voice notes in chat'] }, ...finished]
      await page.clock.runFor(61_000)
      await main.getByText('Voice notes in chat').waitFor()
      assert({
        given: 'an update that finishes while the page is open and a model that fails once',
        should: 'say what is happening, link to the model setting and show the description when it arrives',
        actual: [help, await main.getByRole('link', { name: 'Check the model' }).count()],
        expected: ['/settings/ai/models/tasks/agent-updates', 0],
      })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/settings`)
      await page.locator('.sky-list-row', { hasText: 'Updates' }).click()
      await main.getByText('Voice notes in chat').waitFor()
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      await maybeScreenshot(page, 'updates-phone.png')
      updates = []
      await page.reload()
      await main.getByText('No updates yet.').waitFor()
      await main.getByRole('link', { name: 'About Sky' }).click()
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Updates')

      agent = false
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.goto(`${base}/settings/updates`)
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      assert({
        given: 'a phone, an agent that has not updated yet and the owner’s own Sky',
        should: 'fit the screen, explain the empty page and keep the page out of the owner’s Settings',
        actual: [
          wide,
          new URL(page.url()).pathname,
          await nav.getByRole('button', { name: 'Updates', exact: true }).count(),
          await main.getByRole('link', { name: 'See updates' }).count(),
          errors,
        ],
        expected: [false, '/settings/about', 0, 0, []],
      })
    } finally {
      await browser?.close()
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  },
)
