import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { chromium } from 'playwright'
import { TrackingStore } from '#lib/tracking/store.ts'
import { DAY_REVIEW_DEFAULTS } from '#shared/config/loader.ts'
import type { DayReviewConfig } from '#shared/config/types.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { Instant, instantNow, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { ReviewIdle } from './day/review/idle.ts'
import type { ReviewRuntime } from './day/review/types.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { StreaksStore } from './streaks/store.ts'

test(
  {
    name: 'Day recovery browser E2E: Catch-Up modal closes multiple open days and stale summaries refresh live',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-recovery-e2e-'))
    const timeDir = path.join(root, 'time')
    const todayYmd = '2030-06-18'
    const settings: DayReviewConfig = {
      ...DAY_REVIEW_DEFAULTS,
      multiDayCatchUp: true,
      meetingExpireDays: 7,
      autoRefreshSummaries: true,
    }

    const writeDay = async (ymd: string) => {
      const file = path.join(timeDir, dayFile(ymd))
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(
        file,
        `---\nstarted: 08:00\ntz: America/Chicago\n---\n\n## Professional Todos\n\n- Review Atlas milestone\n\n## Streaks\n\n- Walk outside\n`,
      )
    }

    await writeDay('2030-06-15') // Already summarized + stale
    await writeDay('2030-06-16') // Open
    await writeDay('2030-06-17') // Open
    await writeDay(todayYmd)

    // Make 2030-06-15 summarized and stale with a late meeting note.
    const staleDir = path.join(timeDir, dayDir('2030-06-15'))
    const baseSec = Math.floor(Instant.from(instantNow()).epochMilliseconds / 1_000) - 600
    await writeFile(
      path.join(staleDir, 'summary.md'),
      '## Day at a Glance\n\n### Before late notes\n\nInitial recap of Atlas.\n',
    )
    await utimes(path.join(staleDir, 'summary.md'), baseSec, baseSec)
    const lateMeeting = path.join(staleDir, 'actions', 'meetings', '15-00_Atlas.md')
    await mkdir(path.dirname(lateMeeting), { recursive: true })
    await writeFile(lateMeeting, '# Late Atlas notes\n')
    await utimes(lateMeeting, baseSec + 120, baseSec + 120)

    const streaks = new StreaksStore(
      {
        root,
        timeDir,
        streaksDir: path.join(root, 'streaks'),
        stateDir: path.join(root, '.state/streaks'),
        dayStateDir: path.join(root, '.state/day-planning'),
      },
      async () => new PlainDateTime({ date: todayYmd, time: '10:00' }),
      async () => 'Personal',
      () => settings.autoRefreshSummaries,
    )
    await streaks.create({
      title: 'Walk outside',
      rule: 'Walk 20 minutes.',
      schedule: 'daily',
      start: '2030-06-01',
    })

    const tracking = new TrackingStore(
      {
        root,
        timeDir,
        trackingDir: path.join(root, 'tracking'),
        dataTrackingDir: path.join(root, 'data/tracking'),
        stateDir: path.join(root, '.state/tracking'),
      },
      async () => ({ date: new PlainDate(todayYmd), time: '10:00' }),
    )
    await tracking.create(crypto.randomUUID(), {
      title: 'Sleep',
      question: 'Hours slept?',
      category: 'Health',
      ask: 'morning',
      schedule: 'daily',
      columns: [{ name: 'hours', type: 'number' }],
      start: '2030-06-01',
      end: null,
      markdown: '',
    })

    const idle = new ReviewIdle(path.join(root, '.user-data/state/day-review'))
    const runtime: ReviewRuntime = {
      status: () => idle.status(),
      acknowledge: (day) => idle.acknowledge(day),
      recaps: async () => [{ id: 'slack', title: 'Slack recap', saved: true }],
      recap: async () => 'Already saved.',
      summarize: async (ymd, _signal, opts) => {
        await writeFile(
          path.join(timeDir, dayDir(ymd), 'summary.md'),
          `## Day at a Glance\n\n### ${opts?.force ? 'Refreshed with late notes' : `Closed ${ymd}`}\n\nSummary saved.\n`,
        )
      },
    }

    const app = createTestHttpApp([timeDir], {
      chat: {
        timeDir,
        createSession: async () => {
          throw new Error('No model in this fixture.')
        },
      },
      now: () => new ZonedDateTime({ date: todayYmd, time: '10:00', timezone: 'America/Chicago' }),
      dayReview: runtime,
      dayReviewSettings: () => settings,
      streaks: { store: streaks },
      tracking: { store: tracking },
      userDataDir: path.join(root, '.user-data'),
    })

    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const port = (server.address() as { port: number }).port
    const base = `http://127.0.0.1:${port}`
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
    const errors: string[] = []

    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      page.on('pageerror', (err) => errors.push(err.message))

      // 1. Today shows "2 days not reviewed · Catch up" and opens the Multi-day Catch-Up dialog.
      await page.goto(base)
      const catchUpBtn = page.getByRole('button', { name: 'Catch up on 2 days' })
      await catchUpBtn.waitFor({ state: 'visible' })
      await catchUpBtn.click()
      await page.getByRole('dialog', { name: /Catch up/ }).waitFor({ state: 'visible' })
      const catchUpTitle = await page.title()

      // Toggle a streak in the grid and close all open days.
      const streakBox = page.getByRole('checkbox', { name: 'Walk outside on 2030-06-16' })
      await streakBox.waitFor({ state: 'visible' })
      await streakBox.click()
      await page.getByRole('button', { name: 'Close all (2 days)' }).click()
      await page.getByText('All caught up', { exact: false }).waitFor({ state: 'visible' })
      await page.getByRole('button', { name: 'Done', exact: true }).click()

      // 2. Stale summarized day shows stale banner and refreshes in place.
      await page.goto(`${base}/2030-06-15`)
      await page.getByText('New activity since this summary was written').waitFor({ state: 'visible' })
      await page.getByRole('button', { name: 'Refresh summary' }).first().click()
      await page.getByRole('heading', { name: 'Refreshed with late notes' }).waitFor({ state: 'visible' })
      const staleStillVisible = await page.getByText('New activity since this summary was written').isVisible()

      assert({
        given: 'Multi-day Catch-Up and Refreshable closed days enabled in browser',
        should: 'set Catch up title, close both open days, refresh stale summary cleanly, and produce zero page errors',
        actual: [catchUpTitle, staleStillVisible, errors],
        expected: ['sky · Catch up', false, []],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)
