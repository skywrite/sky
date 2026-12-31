import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { extractText, getDocumentProxy } from 'unpdf'
import type { AgentChat } from '#lib/agents/assignments.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { compileView } from '#lib/views/compile.ts'
import { clearSlideReviewCache, reviewSlideDeck } from '#lib/views/slideReview.ts'
import { buildThemePreviewView } from '#lib/views/themeTool.ts'
import type { SlideThemeRecord } from '#lib/views/themeTypes.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { getThemeAsset } from '../../web/bundle.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'
import { createMadeHost } from './made/createMadeHost.ts'
import { createReferenceHost } from './made/reference/createReferenceHost.ts'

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
    name: 'SlideDeck supports Pop out, Export PDF (no SVG), Sky Made listing, Grid previews, and live Presenter-to-Stage sync',
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-slides-e2e-'))
    const notesDir = path.join(root, 'notes')
    const userDataDir = path.join(root, '.user-data')
    const stateDir = path.join(userDataDir, 'state')
    await mkdir(notesDir, { recursive: true })

    const turnId = '22222222-2222-4222-8222-222222222222'
    const turnView = {
      title: 'Q1 Operating Plan',
      code: DECK_CODE,
      data: DECK_DATA,
    }
    const guestApp = new Hono()
    guestApp.get('/agents/_api/_self/assignments', (c) => {
      if (c.req.query('history') === '1') return c.json({ protocol: 1, agent: 'maya', items: [], requestHistory: [] })
      return c.json({ protocol: 1, agent: 'maya', items: [] })
    })
    guestApp.get('/agents/_api/_self/chat', (c) => {
      if (c.req.query('check') === '1') return c.json({ protocol: 1, agent: 'maya', items: [], turns: [] })
      return c.json({
        protocol: 1,
        agent: 'maya',
        items: [],
        turns: [
          {
            requestId: turnId,
            at: '2026-12-28T09:55:00Z',
            text: 'Build a 4-slide Q1 operating plan deck.',
            reply: 'Here is the interactive Q1 Operating Plan deck.',
            view: turnView,
          },
        ],
      } satisfies AgentChat)
    })
    guestApp.get('/agents/_api/_self/chat/:id/view', (c) => {
      if (c.req.param('id') !== turnId) return c.notFound()
      return c.json({ protocol: 1, agent: 'maya', view: turnView })
    })
    guestApp.get('/agents/_api/_self/apps', (c) => c.json({ protocol: 1, agent: 'maya', apps: [] }))

    const guestServer = serve({ fetch: guestApp.fetch, port: 0, hostname: '127.0.0.1' })
    const guestPort = (guestServer.address() as { port: number }).port
    const agentSummary: AgentSummary = {
      ...pressRelations,
      key: 'maya',
      name: 'Maya',
      role: 'Operating Partner',
      registration: 'reg-maya-slides-1',
      revision: 1,
      port: guestPort,
      timezone: 'UTC',
      status: 'running',
      message: 'Running',
    }
    const agentsHost = {
      identity: () => undefined,
      requireOwner: () => {},
      list: async () => ({ agents: [agentSummary], available: true }),
      assignmentPort: async () => guestPort,
      portrait: async () => null,
    } as unknown as AgentsHost

    const madeConfig = {
      DIR_BASE: root,
      DIR_TIME: path.join(root, 'time'),
      DIR_STATE: stateDir,
      DIR_STATE_AI_CHATS: path.join(stateDir, 'ai', 'chats'),
      DIR_DAY_ATTACHMENTS: path.join(userDataDir, 'attachments'),
      DIR_USER_DATA: userDataDir,
      DIR_FILES: path.join(userDataDir, 'files'),
    }
    const made = createMadeHost(madeConfig, () => null, {
      today: async () => '2026-12-28',
      trashDir: path.join(root, '.trash'),
    })
    const referenceFiles = createReferenceHost(madeConfig, {
      made: made.thing,
      today: async () => '2026-12-28',
      trashDir: path.join(root, '.trash'),
    })

    const app = createTestHttpApp([notesDir], {
      userDataDir,
      agents: agentsHost,
      made,
      referenceFiles,
      now: () => new ZonedDateTime({ date: '2026-12-28', time: '10:00', timezone: 'UTC' }),
    })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    const errors: string[] = []
    const stageLaunches: Array<{ slug: string; ownerKey?: string }> = []
    try {
      // Save Q1 Operating Plan via /apps/_api/kept -> verifies AppsStore + Sky Made persistence together
      const saveRes = await fetch(`${origin}/apps/_api/kept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'q1-operating-plan',
          title: 'Q1 Operating Plan',
          summary: 'Interactive Q1 cash bridge, hiring scenario model, and Q4 allocation deck.',
          ownerName: 'Sky',
          source: 'chat',
          code: DECK_CODE,
          data: DECK_DATA,
        }),
      })

      browser = await launchSharedBrowser()
      const context = await browser.newContext({ viewport: { width: 1360, height: 920 }, acceptDownloads: true })
      const page = await context.newPage()
      page.setDefaultTimeout(15_000)
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

      // Prevent E2E test from launching a real desktop Brave/Chrome window on the host machine
      await page.route('**/apps/_api/present/open-stage', async (route) => {
        const body = route.request().postDataJSON() as { slug: string; kind?: string; ownerKey?: string }
        stageLaunches.push(body)
        const stagePath = body.ownerKey
          ? `/agents/${body.ownerKey}/apps/${body.slug}/stage`
          : body.kind === 'slides'
            ? `/slides/${body.slug}/stage`
            : `/apps/${body.slug}/stage`
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            browser: 'Test Stage',
            stagePath,
          }),
        })
      })

      // 0. Slide decks must NOT appear on the /apps shelf (they belong in Sky Made / /slides/<slug>)
      const appsApiItems = ((await (await fetch(`${origin}/apps/_api`)).json()) as { items: Array<{ slug: string }> })
        .items
      const appsShelfHasDeck = appsApiItems.some((item) => item.slug === 'q1-operating-plan')

      // 1. Inline Chat card + Split Canvas expose Pop out, Export PDF, and "Save to Sky Made" (no Export SVG, no Keep as App)
      await page.goto(`${origin}/agents/maya`)
      const inlineCard = page.locator('.sky-inline-view')
      await inlineCard.waitFor()
      const inlineFrame = inlineCard.frameLocator('iframe.sky-view-iframe')
      await inlineFrame.getByText('Atlas Labs').waitFor()
      await inlineCard.getByRole('button', { name: 'Pop out' }).waitFor()
      await inlineCard.getByRole('button', { name: 'Export PDF' }).waitFor()
      await inlineCard.getByRole('button', { name: 'Save to Sky Made' }).waitFor()
      const inlineSvgBtnCount = await inlineFrame.getByRole('button', { name: 'Export SVG' }).count()
      await maybeScreenshot(page, 'slides-inline-chat.png', { animations: 'disabled' })
      await inlineCard.getByRole('button', { name: 'Expand' }).click()
      const splitCanvas = page.locator('.sky-split-canvas')
      await splitCanvas.waitFor()
      await splitCanvas.getByRole('button', { name: 'Pop out' }).waitFor()
      await splitCanvas.getByRole('button', { name: 'Export PDF' }).waitFor()
      await splitCanvas.getByRole('button', { name: 'Save to Sky Made' }).waitFor()
      await maybeScreenshot(page, 'slides-split-canvas.png', { animations: 'disabled' })

      // 2. Open SlideDeck directly at /slides/q1-operating-plan -> verify Sky Made back link, Sky Slides badge, Present, Pop out, Export PDF
      await page.goto(`${origin}/slides/q1-operating-plan`)
      await page.locator('.sky-app-detail h1').filter({ hasText: 'Q1 Operating Plan' }).waitFor()
      const slidesPageTitle = await page.title()
      const slidesBackText = (await page.locator('.sky-app-back').textContent())?.trim()
      const frame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await frame.getByText('Atlas Labs').waitFor()
      await page.getByRole('button', { name: 'Present' }).waitFor()
      await page.getByRole('button', { name: 'Pop out' }).waitFor()
      await page.getByRole('button', { name: 'Export PDF' }).waitFor()
      const detailSvgBtnCount = await frame.getByRole('button', { name: 'Export SVG' }).count()
      await maybeScreenshot(page, 'slides-detail-keynote.png', { animations: 'disabled' })

      // 3. Switch to Editorial Paper, jump to Slide 3, change hiring plan, click Pop out (stays on detail page!)
      await frame.getByText('Editorial Paper', { exact: true }).click()
      await frame.getByRole('tab', { name: /Live Hiring Model/ }).click()
      await frame.getByText('2 Feb hires stay $484k above our $1.80M reserve floor').waitFor()
      await frame.getByText('Hold hiring', { exact: true }).click()
      await frame.getByText('Holding hiring grows cash to $2.84M by Q3').waitFor()

      const launchesBeforePopOut = stageLaunches.length
      await Promise.all([
        page.waitForResponse('**/apps/_api/present/open-stage'),
        page.getByRole('button', { name: 'Pop out' }).click(),
      ])
      const popOutLaunched = stageLaunches.length === launchesBeforePopOut + 1
      const stayedOnDetailAfterPopOut = (await page.locator('.sky-presenter').count()) === 0
      const syncedAfterPopOut = (await (
        await fetch(`${origin}/apps/_api/present/${encodeURIComponent('kept:q1-operating-plan')}/state`)
      ).json()) as { state?: { index?: number; theme?: string; sharedState?: Record<string, unknown> } }

      // 4. Grid view renders all 4 live scaled slide thumbnails
      await frame.getByRole('button', { name: 'Grid' }).click()
      const gridCards = frame.locator('.sky-slide-preview-card')
      await gridCards.nth(3).waitFor()
      const gridCount = await gridCards.count()
      await gridCards.first().click()
      await frame.getByText('Atlas Labs').waitFor()

      // 5. Launch Presenter Console + dedicated full-bleed Audience Stage tab & verify real-time sync
      await page.getByRole('button', { name: 'Present' }).click()
      await page.locator('.sky-presenter').waitFor()
      await page.locator('.sky-presenter-notes-body').getByText('Set the frame in 20 seconds').waitFor()

      const stagePage = await context.newPage()
      stagePage.on('pageerror', (err) => errors.push(`stage pageerror: ${err.message}`))
      await stagePage.setViewportSize({ width: 1280, height: 720 })
      await stagePage.goto(`${origin}/slides/q1-operating-plan/stage`)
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

      // 6. Verify Sky Slides appears in Sky Made (/made) as "Sky Slides, 4 slides", supports Pop out, and opens in-place at /slides/<slug>
      await page.goto(`${origin}/made`)
      await page.locator('.sky-made-row').filter({ hasText: 'Q1 Operating Plan' }).waitFor()
      const madeRowKind = (
        await page.locator('.sky-made-row .sky-made-kind').filter({ hasText: 'Sky Slides' }).first().textContent()
      )?.trim()
      await page.locator('.sky-made-preview-note').filter({ hasText: 'Interactive slides' }).waitFor()
      const madeKeepForReuseCount = await page.getByRole('button', { name: 'Keep for reuse' }).count()
      await maybeScreenshot(page, 'slides-sky-made.png', { animations: 'disabled' })

      const launchesBeforeMadePopOut = stageLaunches.length
      await Promise.all([
        page.waitForResponse('**/apps/_api/present/open-stage'),
        page.locator('.sky-made-acts').getByRole('button', { name: 'Pop out' }).click(),
      ])
      const madePopOutLaunched = stageLaunches.length === launchesBeforeMadePopOut + 1

      await page.locator('.sky-made-acts').getByRole('link', { name: 'Open' }).click()
      await page.locator('.sky-app-detail h1').filter({ hasText: 'Q1 Operating Plan' }).waitFor()
      const openedFromMadePath = new URL(page.url()).pathname

      // 7. Export real vector 16:9 multi-page PDF via /apps/_api/kept/:slug/pdf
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

      // 8. Mobile 390x844 responsiveness check
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/slides/q1-operating-plan`)
      await page.locator('.sky-app-detail h1').waitFor()
      await page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe').getByText('Atlas Labs').waitFor()
      await maybeScreenshot(page, 'slides-mobile.png', { animations: 'disabled' })
      const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      assert({
        given:
          'a 4-slide SlideDeck across Chat, Split Canvas, /slides, Sky Made, Presenter Console, Stage, and PDF export',
        should:
          'keep decks off the /apps shelf, omit Export SVG, support Pop out and PDF export everywhere, list as Sky Slides in Sky Made opening /slides/<slug>, sync Presenter to Stage, and avoid errors or mobile overflow',
        actual: {
          saveStatus: saveRes.status,
          appsShelfHasDeck,
          slidesPageTitle,
          slidesBackText,
          inlineSvgBtnCount,
          detailSvgBtnCount,
          popOutLaunched,
          stayedOnDetailAfterPopOut,
          syncedAfterPopOutIndex: syncedAfterPopOut.state?.index,
          syncedAfterPopOutTheme: syncedAfterPopOut.state?.theme,
          syncedAfterPopOutPlan: syncedAfterPopOut.state?.sharedState?.plan,
          gridCount,
          stageSidebarCount,
          stageTitle,
          madeRowKind,
          madeKeepForReuseCount,
          madePopOutLaunched,
          openedFromMadePath,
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
          saveStatus: 201,
          appsShelfHasDeck: false,
          slidesPageTitle: 'sky · Q1 Operating Plan · Slides',
          slidesBackText: '‹ Sky Made',
          inlineSvgBtnCount: 0,
          detailSvgBtnCount: 0,
          popOutLaunched: true,
          stayedOnDetailAfterPopOut: true,
          syncedAfterPopOutIndex: 2,
          syncedAfterPopOutTheme: 'editorial',
          syncedAfterPopOutPlan: 'hold',
          gridCount: 4,
          stageSidebarCount: 0,
          stageTitle: 'sky · Q1 Operating Plan · Stage',
          madeRowKind: 'Sky Slides, 4 slides',
          madeKeepForReuseCount: 0,
          madePopOutLaunched: true,
          openedFromMadePath: '/slides/q1-operating-plan',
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
      if ('closeAllConnections' in guestServer) guestServer.closeAllConnections()
      await new Promise<void>((resolve) => guestServer.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Custom Slide Themes manage logos & fonts in Sky Made (/made/themes), apply live on decks & PDFs, and trash safely',
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-themes-e2e-'))
    const notesDir = path.join(root, 'notes')
    const userDataDir = path.join(root, '.user-data')
    const stateDir = path.join(userDataDir, 'state')
    const trashDir = path.join(root, '.trash')
    await mkdir(notesDir, { recursive: true })

    const madeConfig = {
      DIR_BASE: root,
      DIR_TIME: path.join(root, 'time'),
      DIR_STATE: stateDir,
      DIR_STATE_AI_CHATS: path.join(stateDir, 'ai', 'chats'),
      DIR_DAY_ATTACHMENTS: path.join(userDataDir, 'attachments'),
      DIR_USER_DATA: userDataDir,
      DIR_FILES: path.join(userDataDir, 'files'),
    }
    const made = createMadeHost(madeConfig, () => null, {
      today: async () => '2026-12-28',
      trashDir,
    })
    const referenceFiles = createReferenceHost(madeConfig, {
      made: made.thing,
      today: async () => '2026-12-28',
      trashDir,
    })

    const app = createTestHttpApp([notesDir], {
      userDataDir,
      trashDir,
      made,
      referenceFiles,
      now: () => new ZonedDateTime({ date: '2026-12-28', time: '10:00', timezone: 'UTC' }),
    })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    const errors: string[] = []
    try {
      // Seed a deck and create a custom theme with an SVG logo and a custom woff2 font
      await fetch(`${origin}/apps/_api/kept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'q1-operating-plan',
          title: 'Q1 Operating Plan',
          ownerName: 'Sky',
          source: 'chat',
          code: DECK_CODE,
          data: DECK_DATA,
        }),
      })

      const createThemeRes = await fetch(`${origin}/apps/_api/themes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Aurora Midnight',
          description: 'Executive board decks with deep violet-indigo luminance.',
          scheme: 'dark',
          bg: '#0c0f1f',
          bgGradient: 'radial-gradient(circle at 82% 14%, #2a1d5e 0%, #0c0f1f 70%)',
          surface: 'rgba(255, 255, 255, 0.06)',
          border: 'rgba(167, 139, 250, 0.22)',
          fg: '#f6f7ff',
          muted: '#a4accf',
          accent: '#8b5cf6',
          accentSecondary: '#2dd4bf',
          ambientGlow: true,
          headingFont: "'Aurora Display', -apple-system, sans-serif",
          bodyFont: '-apple-system, BlinkMacSystemFont, sans-serif',
          chartColors: ['#8b5cf6', '#2dd4bf', '#60a5fa', '#fbbf24', '#fb7185'],
          positive: '#34d399',
          negative: '#fb7185',
          footerText: 'Atlas Labs · Board Briefing',
        }),
      })

      const createThemeJson = (await createThemeRes.json()) as { theme: SlideThemeRecord }
      const previewDeck = buildThemePreviewView(createThemeJson.theme)
      await fetch(`${origin}/apps/_api/kept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'aurora-preview',
          kind: 'slides',
          title: previewDeck.title,
          ownerName: 'Sky',
          source: 'chat',
          code: previewDeck.code,
          data: previewDeck.data,
        }),
      })

      const logoForm = new FormData()
      logoForm.append(
        'file',
        new File(
          [
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b5cf6"/><stop offset="1" stop-color="#2dd4bf"/></linearGradient></defs><polygon points="16,2 30,16 16,30 2,16" fill="url(#g)"/></svg>',
          ],
          'aurora-mark.svg',
          { type: 'image/svg+xml' },
        ),
      )
      logoForm.append('position', 'top-left')
      logoForm.append('height', '26')
      const logoRes = await fetch(`${origin}/apps/_api/themes/aurora-midnight/logo`, {
        method: 'POST',
        body: logoForm,
      })

      const fontForm = new FormData()
      fontForm.append('file', new File([new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01])], 'AuroraDisplay.woff2'))
      fontForm.append('family', 'Aurora Display')
      fontForm.append('weight', '700')
      const fontRes = await fetch(`${origin}/apps/_api/themes/aurora-midnight/fonts`, {
        method: 'POST',
        body: fontForm,
      })

      const defaultRes = await fetch(`${origin}/apps/_api/themes/default`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: 'aurora-midnight' }),
      })

      browser = await launchSharedBrowser()
      const context = await browser.newContext({ viewport: { width: 1360, height: 920 } })
      const page = await context.newPage()
      page.setDefaultTimeout(15_000)
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

      // 1. Navigate from Sky Made -> Slide Themes management UI (/made/themes)
      await page.goto(`${origin}/made`)
      await page.getByRole('link', { name: /Slide Themes/ }).click()
      await page.locator('.sky-themes-section').filter({ hasText: 'Custom Themes' }).waitFor()
      await page.locator('.sky-theme-card').filter({ hasText: 'Aurora Midnight' }).waitFor()
      await page.locator('.sky-theme-font-list').filter({ hasText: 'Aurora Display' }).waitFor()
      const themesPageTitle = await page.title()
      await maybeScreenshot(page, 'themes-sky-made.png', { animations: 'disabled' })

      // Edit footer text right in ThemeDetails and save
      const footerInput = page.getByLabel('Slide footer (optional)')
      await footerInput.fill('Atlas Labs · Confidential Q1')
      await page.getByRole('button', { name: 'Save changes' }).click()
      await page.getByText('Saved theme changes').waitFor()

      // 2. Open /slides/q1-operating-plan -> switch to Aurora Midnight -> verify custom theme, logo, footer & @font-face!
      await page.goto(`${origin}/slides/q1-operating-plan`)
      const frame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await frame.getByText('Atlas Labs').waitFor()
      await frame.getByRole('button', { name: 'Aurora Midnight' }).click()
      await frame.locator('.sky-slide-stage.theme-custom').waitFor()
      await frame.locator('.sky-slide-brand-logo').waitFor()
      await frame.getByText('Atlas Labs · Confidential Q1').waitFor()
      const iframeHasFontStyle = await frame.locator('#sky-view-root').evaluate(() => {
        const styleEl = document.getElementById('sky-theme-fonts')
        return Boolean(styleEl?.textContent?.includes("font-family:'Aurora Display'"))
      })
      await maybeScreenshot(page, 'slides-custom-theme.png', { animations: 'disabled' })

      // 2b. Verify buildThemePreviewView renders ALL 3 slides including Slide 3 DecisionList + Grid without runtime errors
      await page.goto(`${origin}/slides/aurora-preview`)
      const previewFrame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await previewFrame.getByText('Headline & Brand Atmosphere').waitFor()
      await previewFrame.getByRole('tab', { name: /Waterfall & Decisions/ }).click()
      await previewFrame.getByText('Typography & contrast').waitFor()
      await previewFrame.getByRole('button', { name: 'Grid' }).click()
      await previewFrame.locator('.sky-slide-preview-card').nth(2).waitFor()
      await maybeScreenshot(page, 'theme-preview-slide3-grid.png', { animations: 'disabled' })

      // 3. Export vector 16:9 PDF using the custom theme -> verify updated custom footer text renders in PDF!
      const pdfRes = await fetch(`${origin}/apps/_api/kept/q1-operating-plan/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'aurora-midnight', colorScheme: 'dark' }),
      })
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
      const pdfDoc = await getDocumentProxy(pdfBytes)
      const { totalPages, text: pdfPages } = await extractText(pdfDoc, { mergePages: false })
      const pdfJoined = Array.isArray(pdfPages) ? pdfPages.join('\n') : String(pdfPages)

      // 4. Mobile 390x844 layout check on /made/themes
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/made/themes`)
      await page.locator('.sky-theme-card').filter({ hasText: 'Aurora Midnight' }).waitFor()
      await maybeScreenshot(page, 'themes-mobile.png', { animations: 'disabled' })
      const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      // 5. Move custom theme to Trash from Sky Made -> verifies OS Trash cleanup and safe deck fallback
      await page.setViewportSize({ width: 1360, height: 920 })
      await page.goto(`${origin}/made/themes/aurora-midnight`)
      await page.getByRole('button', { name: 'Move to Trash' }).click()
      await page.getByRole('button', { name: 'Confirm move to Trash' }).click()
      await page.getByText('Moved “Aurora Midnight” to Trash').waitFor()
      const trashedEntries = await readdir(trashDir).catch(() => [])

      assert({
        given: 'a custom theme with SVG logo and woff2 font managed in Sky Made and applied to a deck & PDF export',
        should:
          'upload assets, edit in /made/themes, render custom surface/logo/footer/@font-face live and in PDF, avoid mobile overflow, and move files to Trash cleanly',
        actual: {
          createStatus: createThemeRes.status,
          logoStatus: logoRes.status,
          fontStatus: fontRes.status,
          defaultStatus: defaultRes.status,
          themesPageTitle,
          iframeHasFontStyle,
          pdfStatus: pdfRes.status,
          pdfPages: totalPages,
          pdfHasCustomFooter: pdfJoined.includes('Atlas Labs · Confidential Q1'),
          mobileOverflow,
          trashedCount: trashedEntries.length,
          errors,
        },
        expected: {
          createStatus: 201,
          logoStatus: 200,
          fontStatus: 200,
          defaultStatus: 200,
          themesPageTitle: 'sky · Slide Themes',
          iframeHasFontStyle: true,
          pdfStatus: 200,
          pdfPages: 4,
          pdfHasCustomFooter: true,
          mobileOverflow: false,
          trashedCount: 2,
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

const MEDIA_DECK_CODE = `
import { Slide, SlideDeck, SlideMedia, SlideMetrics, Text } from '@sky/view'

export default function View({ data }: { data: { subtitle: string } }) {
  return (
    <SlideDeck title="Atlas Visual Deck" defaultTheme="keynote">
      <Slide
        layout="cover"
        backgroundImageId="hero"
        kicker="Visual Deck"
        badge="Embedded Media"
        title="Atlas Studio"
        subtitle={data.subtitle}
        notes={['Original cover note.']}
      >
        <SlideMetrics
          items={[
            { label: 'Launch Window', value: 'May 2027' },
            { label: 'Target Margin', value: '+34%', tone: 'positive' },
          ]}
        />
      </Slide>

      <Slide
        layout="split"
        kicker="01 · Hardware Shot"
        title="Milled aluminum frame"
        subtitle="Built with zero external image requests — 100% inline data URIs."
        notes={['Original hardware note.']}
      >
        <SlideMedia id="hero" caption="Studio concept preview rendered inside strict zero-egress CSP." />
      </Slide>

      <Slide
        layout="content"
        kicker="02 · Appendix"
        title="Internal appendix details"
        subtitle="Hidden before presenting to external guests."
        notes={['Appendix note.']}
      >
        <Text>Detailed cost breakdown reserved for internal Q&A.</Text>
      </Slide>
    </SlideDeck>
  )
}
`

const SAMPLE_HERO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e1b4b"/>
      <stop offset="55%" stop-color="#0f766e"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
  </defs>
  <rect width="800" height="450" fill="url(#g)"/>
  <circle cx="620" cy="140" r="140" fill="#38bdf8" fill-opacity="0.35"/>
  <circle cx="220" cy="340" r="120" fill="#a78bfa" fill-opacity="0.30"/>
</svg>`

test(
  {
    name: 'Sky Slides inline editing (reorder, hide, speaker notes, media upload, tweak + undo) propagates to Stage, Presenter, and PDF',
    timeout: 90_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-slides-editor-e2e-'))
    const notesDir = path.join(root, 'notes')
    const userDataDir = path.join(root, '.user-data')
    const trashDir = path.join(root, '.trash')
    await mkdir(notesDir, { recursive: true })

    const app = createTestHttpApp([notesDir], {
      userDataDir,
      trashDir,
      now: () => new ZonedDateTime('2026-12-28T16:30:00Z'),
      tweakViewModel: async (prompt) => {
        const parsed = JSON.parse(prompt) as { code: string }
        return JSON.stringify({
          code: parsed.code.replace('Milled aluminum frame', 'Anodized titanium chassis'),
          summary: 'Updated Slide 02 headline to Anodized titanium chassis.',
        })
      },
    })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const port = (server.address() as { port: number }).port
    const origin = `http://127.0.0.1:${port}`

    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    try {
      // Seed deck via /apps/_api/kept
      const createRes = await fetch(`${origin}/apps/_api/kept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'atlas-visual-deck',
          kind: 'slides',
          title: 'Atlas Visual Deck',
          summary: 'Synthetic visual presentation for slide editing and media E2E.',
          ownerName: 'Sky',
          source: 'chat',
          code: MEDIA_DECK_CODE,
          data: JSON.stringify({ subtitle: 'Zero-egress media & inline slide editing' }),
        }),
      })

      // Attach initial hero SVG via /apps/_api/kept/:slug/media
      const heroForm = new FormData()
      heroForm.append('id', 'hero')
      heroForm.append('alt', 'Atlas gradient studio artwork')
      heroForm.append('file', new File([SAMPLE_HERO_SVG], 'hero.svg', { type: 'image/svg+xml' }))
      const heroRes = await fetch(`${origin}/apps/_api/kept/atlas-visual-deck/media`, {
        method: 'POST',
        body: heroForm,
      })

      browser = await launchSharedBrowser()
      const context = await browser.newContext({ viewport: { width: 1360, height: 980 } })
      const page = await context.newPage()
      page.setDefaultTimeout(12_000)
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

      // 1. Open /slides/atlas-visual-deck -> verify full-bleed cover background photo + SlideEditorPanel
      await page.goto(`${origin}/slides/atlas-visual-deck`)
      const frame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await frame.getByText('Atlas Studio').waitFor()
      await frame.locator('.sky-slide-bg-photo').waitFor()
      const editor = page.getByRole('region', { name: 'Edit Slide' })
      await editor.waitFor()
      await maybeScreenshot(page, 'slides-editor-cover-bg.png', { animations: 'disabled' })

      // 2. Navigate to Slide 02 -> verify <SlideMedia> rendered, edit speaker notes, and Tweak slide + Undo tweak!
      await frame.getByRole('tab', { name: /Hardware Shot/ }).click()
      await frame.locator('.sky-slide-media img').waitFor()
      await frame.getByText('Milled aluminum frame').waitFor()
      await maybeScreenshot(page, 'slides-editor-media-split.png', { animations: 'disabled' })

      // Edit speaker notes inline
      const notesBox = editor.getByLabel('Speaker notes for slide 2')
      await notesBox.fill('Call out the milled enclosure.\nConfirm Q2 tooling date.')
      await editor.getByRole('button', { name: 'Save notes' }).click()
      await editor.getByText('Saved speaker notes.').waitFor()

      // Tweak Slide 02 with Sky -> verifies live TSX update & Undo tweak restoration
      await editor.getByLabel('Tweak this slide with Sky').fill('Change headline to Anodized titanium chassis')
      await editor.getByRole('button', { name: 'Tweak slide' }).click()
      await editor.getByText('Updated Slide 02 headline to Anodized titanium chassis.').waitFor()
      await frame.getByText('Anodized titanium chassis').waitFor()

      await editor.getByRole('button', { name: 'Undo tweak' }).click()
      await editor.getByText('Restored previous version.').waitFor()
      await frame.getByText('Milled aluminum frame').waitFor()

      // 3. Reorder Slide 02 to Slide 01 (Move left) and hide Slide 03 (Appendix)
      await editor.getByRole('button', { name: '← Move left' }).click()
      await editor.getByText('Moved slide to position 01.').waitFor()
      await frame.getByRole('tab', { name: /Appendix/ }).click()
      await editor.getByRole('button', { name: 'Hide slide' }).click()
      await editor.getByText('Slide hidden from Stage & PDF.').waitFor()
      await frame.getByText('Hidden from Stage & PDF').waitFor()
      await maybeScreenshot(page, 'slides-editor-hidden.png', { animations: 'disabled' })

      // 4. Verify Presenter Console starts on visible reordered slides and displays our edited speaker notes!
      await frame.getByRole('tab', { name: /Hardware Shot/ }).click()
      await page.getByRole('button', { name: 'Present' }).click()
      const presenter = page.locator('.sky-presenter')
      await presenter.waitFor()
      await presenter.getByText('Call out the milled enclosure.').waitFor()
      const presenterSlideCountText = await presenter.locator('.sky-presenter-col-label').first().innerText()
      await presenter.getByRole('button', { name: 'End presentation' }).click()

      // 5. Verify Export PDF excludes hidden Appendix slide (2 pages) and respects new order (Hardware Shot on page 1)
      const pdfRes = await fetch(`${origin}/apps/_api/kept/atlas-visual-deck/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'keynote', colorScheme: 'dark' }),
      })
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
      const pdfDoc = await getDocumentProxy(pdfBytes)
      const { totalPages, text: pdfPages } = await extractText(pdfDoc, { mergePages: false })
      const page1Text = Array.isArray(pdfPages) ? (pdfPages[0] ?? '') : String(pdfPages)
      const allPdfText = Array.isArray(pdfPages) ? pdfPages.join('\n') : String(pdfPages)

      // 6. Verify Audience Stage shows only the 2 visible slides (excludes Appendix)
      const stagePage = await context.newPage()
      await stagePage.goto(`${origin}/slides/atlas-visual-deck/stage`)
      const stageFrame = stagePage.frameLocator('iframe.sky-view-iframe')
      await stageFrame.getByText('Milled aluminum frame').waitFor()
      const stageCounter = await stageFrame.locator('.sky-slide-counter').innerText()
      await stagePage.close()

      assert({
        given: 'a slide deck with embedded media, inline speaker notes, reorder, hidden slide, and tweak/undo',
        should:
          'render media cleanly, apply tweak/undo, reflect edited notes in Presenter, and honor order/hiding in Stage and PDF',
        actual: {
          createStatus: createRes.status,
          heroStatus: heroRes.status,
          presenterShowsTwoSlides: presenterSlideCountText.includes('01 / 02'),
          pdfStatus: pdfRes.status,
          pdfPages: totalPages,
          pdfPage1HasMovedSlide: page1Text.includes('Milled aluminum frame'),
          pdfExcludesHiddenSlide: !allPdfText.includes('Internal appendix details'),
          stageCounter,
          errors,
        },
        expected: {
          createStatus: 201,
          heroStatus: 201,
          presenterShowsTwoSlides: true,
          pdfStatus: 200,
          pdfPages: 2,
          pdfPage1HasMovedSlide: true,
          pdfExcludesHiddenSlide: true,
          stageCounter: '01 / 02',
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

test(
  {
    name: 'reviewSlideDeck captures 1280x720 Chromium screenshots, flags DOM overflow/overlap/missing media with 0 false positives, and caches passing slides',
    timeout: 60_000,
  },
  async () => {
    clearSlideReviewCache()

    const deckCode = `
import { Slide, SlideDeck, SlideMedia, SlideMetrics, Text } from '@sky/view'

export default function View() {
  const longLines = Array.from({ length: 28 }, (_, i) => 'Overflow line ' + (i + 1) + ' — Atlas quarterly capacity notes.')
  return (
    <SlideDeck title="Atlas Review Fixture" defaultTheme="keynote">
      <Slide layout="cover" kicker="Atlas · Q2" title="Clean Cover Slide" subtitle="Balanced typography with zero defects.">
        <SlideMetrics items={[{ label: 'Cash', value: '$2.4M' }, { label: 'Growth', value: '+18%', tone: 'positive' }]} />
      </Slide>
      <Slide layout="content" kicker="01 · Media" title="Missing Attachment Check">
        <SlideMedia id="unattached-hero" caption="Missing media fixture" />
      </Slide>
      <Slide layout="content" kicker="02 · Overflow" title="Clipped Content Check">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {longLines.map((line, idx) => (
            <Text key={idx} size="lg">{line}</Text>
          ))}
        </div>
      </Slide>
      <Slide layout="content" kicker="03 · Overlap" title="Colliding SVG Labels">
        <svg viewBox="0 0 1120 340" width="100%" role="img" aria-label="Overlap test">
          <text x="120" y="160" fontSize="32" fill="#F5F7FB">Primary Headline Label</text>
          <text x="135" y="164" fontSize="32" fill="#59C6AD">Colliding Caption Label</text>
        </svg>
      </Slide>
    </SlideDeck>
  )
}
`
    const compiled = await compileView(deckCode)
    if (!compiled.ok) throw new Error(compiled.error)

    const [jsAsset, cssAsset] = await Promise.all([getThemeAsset('viewRuntime.js'), getThemeAsset('viewRuntime.css')])
    if (!jsAsset || !cssAsset) throw new Error('Missing viewRuntime assets')
    const decoder = new TextDecoder()
    const runtimeJs = decoder.decode(jsAsset.content)
    const runtimeCss = decoder.decode(cssAsset.content)

    const capturedPngSizes: number[] = []
    let visionCalls = 0
    const first = await reviewSlideDeck({
      runtimeJs,
      runtimeCss,
      compiled: compiled.compiled,
      data: {},
      photos: {},
      cacheScope: 'atlas-review-fixture-e2e',
      visualModel: async (png) => {
        visionCalls++
        capturedPngSizes.push(png.byteLength)
        return {
          firstFocus: 'Main slide area',
          takeaway: 'Synthetic fixture slide',
          verdict: 'pass',
          reason: 'Stubbed vision pass to isolate deterministic DOM checks.',
          change: '',
        }
      },
    })

    // Second run with the same deck: Slide 1 (which passed cleanly) should be skipped from cache!
    const callsBeforeSecond = visionCalls
    const second = await reviewSlideDeck({
      runtimeJs,
      runtimeCss,
      compiled: compiled.compiled,
      data: {},
      photos: {},
      cacheScope: 'atlas-review-fixture-e2e',
      visualModel: async () => {
        visionCalls++
        return {
          firstFocus: 'Main slide area',
          takeaway: 'Synthetic fixture slide',
          verdict: 'pass',
          reason: 'Stubbed pass',
          change: '',
        }
      },
    })

    const bySlide = new Map((first.issues ?? []).map((issue) => [issue.slide, issue]))
    assert({
      given:
        'a 4-slide deck with 1 clean slide and 3 distinct DOM defects (missing media, vertical overflow, overlapping SVG text)',
      should:
        'flag only slides 2–4 with accurate DOM diagnostics, capture real PNG screenshots, and cache slide 1 on rerun',
      actual: {
        firstStatus: first.status,
        slideCount: first.slideCount,
        pngCount: capturedPngSizes.length,
        allPngsNonEmpty: capturedPngSizes.every((n) => n > 2000),
        slide1Flagged: bySlide.has(1),
        slide2HasMissingMedia: bySlide.get(2)?.domIssues.some((d) => d.includes('Missing image placeholder')) ?? false,
        slide3HasOverflow: bySlide.get(3)?.domIssues.some((d) => d.includes('overflows vertically')) ?? false,
        slide4HasOverlap: bySlide.get(4)?.domIssues.some((d) => d.includes('Overlapping text')) ?? false,
        secondCached: second.cached,
        secondVisionCalls: visionCalls - callsBeforeSecond,
      },
      expected: {
        firstStatus: 'issues',
        slideCount: 4,
        pngCount: 4,
        allPngsNonEmpty: true,
        slide1Flagged: false,
        slide2HasMissingMedia: true,
        slide3HasOverflow: true,
        slide4HasOverlap: true,
        secondCached: 1,
        secondVisionCalls: 3,
      },
    })
  },
)
