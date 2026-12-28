import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { extractText, getDocumentProxy } from 'unpdf'
import { createAppsStore } from '#lib/views/apps.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const DECK_CODE = `
import { useMemo } from 'react'
import {
  BarChart,
  SankeyChart,
  SegmentedControl,
  Slide,
  SlideDeck,
  SlideMetrics,
  Stack,
  TimeSeriesChart,
  useDeckState,
} from '@sky/view'

export default function View({ data }: {
  data: {
    bridge: Array<{ label: string; fullLabel: string; value: number; kind?: 'total' | 'delta' }>
    actuals: Array<{ date: string; label: string; cash: number }>
    sankey: { nodes: Array<{ name: string }>; links: Array<{ source: number; target: number; value: number }> }
  }
}) {
  const [plan, setPlan] = useDeckState<'hold' | 'two-feb' | 'four-jan'>('plan', 'two-feb')

  const projection = useMemo(() => {
    const start = data.actuals[data.actuals.length - 1]
    const delta = plan === 'hold' ? 280000 : plan === 'two-feb' ? 60000 : -240000
    return [
      { date: start.date, value: start.cash },
      { date: '2027-04-01', value: start.cash + delta },
      { date: '2027-07-01', value: start.cash + delta * 2 },
    ]
  }, [data.actuals, plan])

  const headline =
    plan === 'hold'
      ? 'Holding hiring grows cash to $2.84M by Q3'
      : plan === 'four-jan'
        ? '4 Jan hires dip below our $1.80M reserve floor'
        : '2 Feb hires stay $484k above our $1.80M reserve floor'

  const callout = plan === 'hold' ? '+$1.04M' : plan === 'four-jan' ? '-$20k' : '+$484k'
  const calloutTone = plan === 'four-jan' ? 'negative' : 'positive'

  return (
    <SlideDeck title="Q1 Operating Plan" defaultTheme="keynote">
      <Slide
        layout="cover"
        kicker="Q1 2027 Operating Plan"
        badge="Live Interactive Deck"
        title="Atlas Labs"
        subtitle="Cash Outlook & Hiring Decision"
        notes={[
          'Set the frame in 20 seconds: Q4 crossed cash-flow positive and cash now sits at $2.28M.',
          'Today we are making one concrete hiring decision for Q1.',
        ]}
      >
        <SlideMetrics
          items={[
            { label: 'Cash on hand', value: '$2.28M' },
            { label: 'Q4 MRR growth', value: '+18.2%', tone: 'positive' },
            { label: 'Key decision', value: '2 Feb hires' },
          ]}
        />
      </Slide>

      <Slide
        layout="chart"
        kicker="01 · Cash Bridge"
        title="Q4 grew cash by $42k — first net-positive quarter"
        subtitle="$995k in SaaS and Enterprise inflow outpaced $953k total operating spend."
        callout="+$42k"
        calloutTone="positive"
        notes={['SaaS plus Enterprise covered total spend for the first time.']}
      >
        <BarChart data={data.bridge} mode="waterfall" format="usd" height={290} />
      </Slide>

      <Slide
        layout="chart"
        kicker="02 · Live Hiring Model"
        title={headline}
        subtitle="Switch hiring timing below — updates both Presenter Console and Audience Stage live."
        callout={callout}
        calloutTone={calloutTone}
        notes={['Click Hold, 2 Feb hires, or 4 Jan hires live during Q&A.']}
      >
        <Stack gap="sm">
          <SegmentedControl
            size="xs"
            value={plan}
            onChange={(val) => setPlan(val as 'hold' | 'two-feb' | 'four-jan')}
            data={[
              { label: 'Hold hiring', value: 'hold' },
              { label: '2 hires · Feb', value: 'two-feb' },
              { label: '4 hires · Jan', value: 'four-jan' },
            ]}
          />
          <TimeSeriesChart
            data={data.actuals}
            series={[{ key: 'cash', label: 'Actual cash' }]}
            projection={projection}
            threshold={1800000}
            format="usd"
            height={235}
          />
        </Stack>
      </Slide>

      <Slide
        layout="chart"
        kicker="03 · Capital Allocation"
        title="62% of Q4 inflow went into product and AI"
        subtitle="$1.06M total inflow to $107k retained net surplus."
        notes={['Engineering and AI infrastructure remain the primary allocation.']}
      >
        <SankeyChart data={data.sankey} unit="k" height={280} />
      </Slide>
    </SlideDeck>
  )
}
`

const DECK_DATA = JSON.stringify({
  bridge: [
    { label: 'Oct 1', fullLabel: 'Starting cash', value: 2238000, kind: 'total' },
    { label: 'SaaS', fullLabel: 'Core SaaS inflow', value: 720000, kind: 'delta' },
    { label: 'Ent', fullLabel: 'Enterprise inflow', value: 275000, kind: 'delta' },
    { label: 'Payroll', fullLabel: 'Payroll & benefits', value: -580000, kind: 'delta' },
    { label: 'Infra', fullLabel: 'AI & cloud spend', value: -214000, kind: 'delta' },
    { label: 'Ops', fullLabel: 'GTM & operations', value: -159000, kind: 'delta' },
    { label: 'Dec 31', fullLabel: 'Ending cash', value: 2280000, kind: 'total' },
  ],
  actuals: [
    { date: '2026-09-01', label: 'Sep', cash: 2140000 },
    { date: '2026-10-01', label: 'Oct', cash: 2190000 },
    { date: '2026-11-01', label: 'Nov', cash: 2238000 },
    { date: '2026-12-01', label: 'Dec', cash: 2280000 },
  ],
  sankey: {
    nodes: [
      { name: 'Q4 Inflow ($1,060k)' },
      { name: 'Engineering ($445k)' },
      { name: 'AI & Infra ($214k)' },
      { name: 'GTM & Ops ($294k)' },
      { name: 'Net Surplus ($107k)' },
    ],
    links: [
      { source: 0, target: 1, value: 445 },
      { source: 0, target: 2, value: 214 },
      { source: 0, target: 3, value: 294 },
      { source: 0, target: 4, value: 107 },
    ],
  },
})

test(
  {
    name: 'SlideDeck renders themes, Grid previews, SVG export, live Presenter-to-Stage sync, and vector 16:9 PDF export',
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-slides-e2e-'))
    const notesDir = path.join(root, 'notes')
    const userDataDir = path.join(root, '.user-data')
    await mkdir(notesDir, { recursive: true })

    const apps = createAppsStore(path.join(userDataDir, 'state/apps'), () => '2026-12-28 10:00 UTC')
    await apps.save({
      slug: 'q1-operating-plan',
      title: 'Q1 Operating Plan',
      summary: 'Interactive Q1 cash bridge, hiring scenario model, and Q4 allocation deck.',
      ownerName: 'Sky',
      source: 'chat',
      code: DECK_CODE,
      data: DECK_DATA,
    })

    const app = createTestHttpApp([notesDir], {
      userDataDir,
      now: () => new ZonedDateTime({ date: '2026-12-28', time: '10:00', timezone: 'UTC' }),
    })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    const errors: string[] = []
    try {
      browser = await launchSharedBrowser()
      const context = await browser.newContext({ viewport: { width: 1360, height: 920 }, acceptDownloads: true })
      const page = await context.newPage()
      page.setDefaultTimeout(15_000)
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

      // Prevent E2E test from launching a real desktop Brave/Chrome window on the host machine
      await page.route('**/apps/_api/present/open-stage', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            browser: 'Test Stage',
            stagePath: '/apps/q1-operating-plan/stage',
          }),
        })
      })

      // 1. Open SlideDeck App -> verify auto-detected Present & Export PDF controls
      await page.goto(`${origin}/apps/q1-operating-plan`)
      await page.locator('.sky-app-detail h1').filter({ hasText: 'Q1 Operating Plan' }).waitFor()
      const frame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await frame.getByText('Atlas Labs').waitFor()
      await page.getByRole('button', { name: 'Present' }).waitFor()
      await page.getByRole('button', { name: 'Export PDF' }).waitFor()
      await maybeScreenshot(page, 'slides-detail-keynote.png', { animations: 'disabled' })

      // 2. Switch to Editorial Paper, jump to Slide 3, change hiring plan, verify live update
      await frame.getByText('Editorial Paper', { exact: true }).click()
      await frame.getByRole('tab', { name: /Live Hiring Model/ }).click()
      await frame.getByText('2 Feb hires stay $484k above our $1.80M reserve floor').waitFor()
      await frame.getByText('Hold hiring', { exact: true }).click()
      await frame.getByText('Holding hiring grows cash to $2.84M by Q3').waitFor()
      await maybeScreenshot(page, 'slides-detail-editorial-live.png', { animations: 'disabled' })

      // 3. Export SVG from sandboxed iframe -> host triggers download with resolved colors (zero var(--))
      const [svgDownload] = await Promise.all([
        page.waitForEvent('download'),
        frame.getByRole('button', { name: 'Export SVG' }).click(),
      ])
      const svgPath = await svgDownload.path()
      const svgText = svgPath ? await readFile(svgPath, 'utf8') : ''
      const svgValid =
        svgText.startsWith('<?xml') &&
        svgText.includes('<svg') &&
        svgText.includes('Holding hiring grows cash to $2.84M by Q3') &&
        !svgText.includes('fill="var(--')

      // 4. Grid view renders all 4 live scaled slide thumbnails
      await frame.getByRole('button', { name: 'Grid' }).click()
      const gridCards = frame.locator('.sky-slide-preview-card')
      await gridCards.nth(3).waitFor()
      const gridCount = await gridCards.count()
      await maybeScreenshot(page, 'slides-grid.png', { animations: 'disabled' })
      await gridCards.first().click()
      await frame.getByText('Atlas Labs').waitFor()

      // 5. Launch Presenter Console + dedicated full-bleed Audience Stage tab & verify real-time sync
      await page.getByRole('button', { name: 'Present' }).click()
      await page.locator('.sky-presenter').waitFor()
      await page.locator('.sky-presenter-notes-body').getByText('Set the frame in 20 seconds').waitFor()

      const stagePage = await context.newPage()
      stagePage.on('pageerror', (err) => errors.push(`stage pageerror: ${err.message}`))
      await stagePage.setViewportSize({ width: 1280, height: 720 })
      await stagePage.goto(`${origin}/apps/q1-operating-plan/stage`)
      const stageSidebarCount = await stagePage.locator('.sky-side').count()
      const stageFrame = stagePage.locator('.sky-stage-shell').frameLocator('iframe.sky-view-iframe')
      await stageFrame.getByText('Atlas Labs').waitFor()
      const stageTitle = await stagePage.title()

      // Advance Presenter Console to Slide 3 and toggle "4 hires · Jan" -> verify Stage updates live!
      await page.locator('.sky-presenter-pill').nth(2).click()
      const presenterLiveFrame = page.locator('.sky-presenter-stage-card').frameLocator('iframe.sky-view-iframe')
      await presenterLiveFrame.getByText('4 hires · Jan', { exact: true }).click()
      await stageFrame.getByText('4 Jan hires dip below our $1.80M reserve floor').waitFor()
      await maybeScreenshot(page, 'slides-presenter-console.png', { animations: 'disabled' })
      await maybeScreenshot(stagePage, 'slides-audience-stage.png', { animations: 'disabled' })

      await stagePage.close()
      await page.getByRole('button', { name: 'End presentation' }).click()
      await page.locator('.sky-app-detail-stage').waitFor()

      // 6. Export real vector 16:9 multi-page PDF via /apps/_api/kept/:slug/pdf
      const pdfRes = await fetch(`${origin}/apps/_api/kept/q1-operating-plan/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'editorial', sharedState: { plan: 'hold' }, colorScheme: 'light' }),
      })
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
      const pdfHeader = new TextDecoder().decode(pdfBytes.slice(0, 5))
      const pdfDoc = await getDocumentProxy(pdfBytes)
      const { totalPages, text: pdfPages } = await extractText(pdfDoc, { mergePages: false })
      const pdfJoined = Array.isArray(pdfPages) ? pdfPages.join('\n') : String(pdfPages)

      // 7. Mobile 390x844 responsiveness check
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/apps/q1-operating-plan`)
      await page.locator('.sky-app-detail h1').waitFor()
      await page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe').getByText('Atlas Labs').waitFor()
      await maybeScreenshot(page, 'slides-mobile.png', { animations: 'disabled' })
      const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      assert({
        given: 'an interactive 4-slide SlideDeck App with live controls, Presenter Console, Stage, SVG, and PDF export',
        should:
          'render themes and Grid thumbnails, export concrete SVGs, sync Presenter to full-bleed Stage live, generate a 4-page vector PDF capturing live state, and avoid errors or mobile overflow',
        actual: {
          svgValid,
          gridCount,
          stageSidebarCount,
          stageTitle,
          pdfStatus: pdfRes.status,
          pdfContentType: pdfRes.headers.get('content-type'),
          pdfHeader,
          pdfPages: totalPages,
          pdfHasCover: pdfJoined.includes('Atlas Labs'),
          pdfHasSyncedScenario: pdfJoined.includes('Holding hiring grows cash to $2.84M by Q3'),
          pdfHasAllocation: pdfJoined.includes('62% of Q4 inflow'),
          mobileOverflow,
          errors,
        },
        expected: {
          svgValid: true,
          gridCount: 4,
          stageSidebarCount: 0,
          stageTitle: 'sky · Q1 Operating Plan · Stage',
          pdfStatus: 200,
          pdfContentType: 'application/pdf',
          pdfHeader: '%PDF-',
          pdfPages: 4,
          pdfHasCover: true,
          pdfHasSyncedScenario: true,
          pdfHasAllocation: true,
          mobileOverflow: false,
          errors: [],
        },
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)
