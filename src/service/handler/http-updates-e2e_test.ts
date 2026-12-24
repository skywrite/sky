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
import type { UpdateLog } from './settings/updates.ts'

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
    summary: {
      abilities: [
        { title: 'Document quotes', detail: 'cites source documents inside project decisions' },
        { title: 'Shared office files', detail: 'reads PDF and Word attachments directly' },
      ],
      improved: 'Project goals load faster when switching tabs.',
    },
    migration: {
      notes: 11,
      inspector: 'pi',
      changes: [
        { kind: 'move', from: 'streaks', to: 'habits' },
        { kind: 'key', from: 'Done', to: 'Outcome' },
      ],
    },
  }),
  update('2030-01-16T05:38:00Z', {
    files: 4,
    summary: { abilities: [], improved: 'Starting a new day no longer hangs.' },
  }),
  update('2030-01-15T23:40:00Z', { to: build('a'), files: 0, migration: { notes: 0, changes: [], inspector: 'pi' } }),
  update('2030-01-15T23:13:00Z', {
    files: 1,
    summary: { abilities: [], improved: 'Decision list updates at once.' },
    migration: 'off',
  }),
  // Legacy news-only entry from before structured summaries — must still render cleanly.
  update('2030-01-12T14:51:00Z', {
    files: 181,
    news: ['Spreadsheet formulas, not just numbers', 'Terminal jobs, including software installs'],
    migration: 'off',
  }),
]

test(
  {
    name: 'An agent lists what its updates brought in Day Cards, and the owner’s Sky sends that address to About Sky',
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
    app.get('/settings/_api/updates/log', (c) =>
      c.json({
        updates,
        status: {
          policy: { mode: 'autonomous', migrate: true },
          buildHead: build('e'),
          lastSuccessfulCheckAt: Instant.from('2030-01-16T18:29:00Z').epochMilliseconds,
        },
      } satisfies UpdateLog),
    )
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
      const home = page.locator('[data-settings-section="home"]')

      await page.goto(`${base}/settings`)
      const firstLabels = [
        await home.locator('.sky-list-row .sky-list-label').first().textContent(),
        await home.locator('.sky-list-row .sky-list-label').nth(1).textContent(),
      ]
      await home.getByRole('link', { name: /^Updates/ }).click()
      await main.getByText('Document quotes').waitFor()
      const days = await main.locator('.sky-updates-day').evaluateAll((sections) =>
        sections.map((section) => ({
          heading: section.querySelector('h2')?.textContent,
          date: section.querySelector('.sky-updates-date')?.textContent ?? null,
          count: section.querySelector('.sky-updates-count')?.textContent,
          hasCols: !!section.querySelector('.sky-updates-cols'),
          rows: [...section.querySelectorAll('.sky-updates-row')].map((row) => ({
            time: row.querySelector('.sky-updates-time')?.textContent,
            body: row.querySelector('.sky-updates-body')?.textContent,
            mig: row.querySelector('.sky-updates-mig')?.textContent,
            diff: row.querySelector('.sky-updates-diff')?.textContent ?? '',
          })),
        })),
      )
      const link = main.getByRole('link', { name: '119 files' })
      const opened = [
        await page.title(),
        new URL(page.url()).pathname,
        ...firstLabels,
        await link.getAttribute('href'),
        await main.locator('.sky-updates-summary').textContent(),
        await main.locator('.sky-scroll').getByRole('button').count(),
      ]
      await maybeScreenshot(page, 'updates.png')
      assert({
        given: 'an agent with structured, fix-only, notebook-check, and legacy updates across three days',
        should:
          'group into Day Cards with column labels on the first card, right-side migrations only when changed, and status strip',
        actual: [opened, days],
        expected: [
          [
            'sky · Updates',
            '/settings/updates',
            'Appearance',
            'Updates',
            `https://github.com/skywrite/sky/compare/${build('d')}...${build('e')}`,
            'Up to dateUpdated 30 minutes agoeeeeeeeAuto-updates & migrations onManage in About Sky →',
            0,
          ],
          [
            {
              heading: 'Today',
              date: 'Jan 16',
              count: '2 updates',
              hasCols: true,
              rows: [
                {
                  time: '18:00',
                  body:
                    'Document quotes—cites source documents inside project decisions' +
                    'Shared office files—reads PDF and Word attachments directly' +
                    'Also improved: Project goals load faster when switching tabs.',
                  mig: 'Migrated· 11 notesstreaks→habitsDone→OutcomePi inspected the code',
                  diff: '119 files',
                },
                {
                  time: '05:38',
                  body: 'Improved: Starting a new day no longer hangs.',
                  mig: '',
                  diff: '4 files',
                },
              ],
            },
            {
              heading: 'Yesterday',
              date: 'Jan 15',
              count: '2 updates',
              hasCols: false,
              rows: [
                {
                  time: '23:40',
                  body: 'Notebook checked — nothing to change',
                  mig: 'Pi inspected the code',
                  diff: '',
                },
                {
                  time: '23:13',
                  body: 'Improved: Decision list updates at once.',
                  mig: 'Notebook changes off',
                  diff: '1 file',
                },
              ],
            },
            {
              heading: 'Saturday',
              date: 'Jan 12',
              count: '1 update',
              hasCols: false,
              rows: [
                {
                  time: '14:51',
                  body: 'Spreadsheet formulas, not just numbersTerminal jobs, including software installs',
                  mig: 'Notebook changes off',
                  diff: '181 files',
                },
              ],
            },
          ],
        ],
      })

      // Status strip links directly to About Sky, and About Sky links back here.
      await main.getByRole('link', { name: /Manage in About Sky/ }).click()
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      await main.getByRole('link', { name: 'See updates' }).click()
      await main.getByText('Document quotes').waitFor()
      assert({
        given: 'navigating between Updates and About Sky',
        should: 'round-trip in place without losing the page title',
        actual: [await page.title(), new URL(page.url()).pathname],
        expected: ['sky · Updates', '/settings/updates'],
      })

      // A new update appears by itself: first while a model reads it, then a failure warning, then its summary.
      updates = [update('2030-01-16T18:29:00Z', { files: 7, migration: 'off' }), ...finished]
      await page.clock.runFor(61_000)
      await main.getByText('Reading the changes…').waitFor()
      updates = [{ ...updates[0]!, failures: 1 }, ...finished]
      await page.clock.runFor(6000)
      await main.getByText('No description yet', { exact: true }).waitFor()
      const help = await main.getByRole('link', { name: /Check the model/ }).getAttribute('href')
      await maybeScreenshot(page, 'updates-waiting.png')
      updates = [
        {
          ...updates[0]!,
          failures: undefined,
          summary: { abilities: [{ title: 'Voice notes', detail: 'record and send voice replies in chat' }] },
        },
        ...finished,
      ]
      await page.clock.runFor(61_000)
      await main.getByText('Voice notes').waitFor()
      assert({
        given: 'an update that finishes while the page is open and a model that fails once',
        should: 'say what is happening, link to the model setting and show the structured summary when it arrives',
        actual: [help, await main.getByRole('link', { name: /Check the model/ }).count()],
        expected: ['/settings/ai/models/tasks/agent-updates', 0],
      })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/settings`)
      await page.locator('.sky-list-row', { hasText: 'Updates' }).click()
      await main.getByText('Voice notes').waitFor()
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      await maybeScreenshot(page, 'updates-phone.png')
      updates = []
      await page.reload()
      await main.getByText('No updates yet.').waitFor()
      await main.getByRole('link', { name: 'About Sky', exact: true }).click()
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Updates')

      agent = false
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.goto(`${base}/settings/updates`)
      await page.waitForFunction(() => document.title === 'sky · About Sky')
      const redirectedUrl = new URL(page.url()).pathname
      const seeUpdatesCount = await main.getByRole('link', { name: 'See updates' }).count()
      await page.goto(`${base}/settings`)
      await home.waitFor()
      assert({
        given: 'a phone, an agent that has not updated yet and the owner’s own Sky',
        should: 'fit the screen, explain the empty page and keep the page out of the owner’s Settings',
        actual: [
          wide,
          redirectedUrl,
          await home.getByRole('link', { name: /^Updates/ }).count(),
          seeUpdatesCount,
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
