import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import sharp from 'sharp'
import type { AgentChat, AgentMessage } from '#lib/agents/assignments.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const PROJECTION_VIEW_CODE = `
import { useMemo, useState } from 'react'
import { MetricStrip, RingGauge, Slider, Stack, Text, TimeSeriesChart } from '@sky/view'

export default function View({ data }: { data: { actuals: Array<{ date: string; trend: number }>; goal: number } }) {
  const [extraBurn, setExtraBurn] = useState(500)
  const projection = useMemo(() => {
    const last = data.actuals[data.actuals.length - 1]
    const weeklyDrop = 1.0 + extraBurn / 3500
    return [
      { date: last.date, value: last.trend },
      { date: '2026-05-01', value: Number((last.trend - weeklyDrop * 4).toFixed(1)) },
      { date: '2026-06-01', value: Number((last.trend - weeklyDrop * 8).toFixed(1)) },
    ]
  }, [data.actuals, extraBurn])

  return (
    <Stack gap="md">
      <MetricStrip
        items={[
          { label: '7-day trend', value: '184.2 lb', tone: 'positive', hint: '-1.2 lb/wk' },
          { label: 'Goal weight', value: '175.0 lb', hint: 'On pace for Jun' },
          { label: 'Protein avg', value: '176 g', tone: 'positive', hint: 'Target 175 g' },
        ]}
      />
      <RingGauge
        items={[
          { label: 'Protein', value: 176, target: 175, displayValue: '176g', subtitle: 'of 175g', color: 'teal' },
          { label: 'Steps', value: 9400, target: 10000, displayValue: '9.4k', subtitle: 'of 10k', color: 'blue' },
          { label: 'Sleep', value: 7.4, target: 8, displayValue: '7.4h', subtitle: 'of 8.0h', color: 'grape' },
        ]}
      />
      <Stack gap={4}>
        <Text size="xs" c="dimmed">Extra weekly cardio burn: +{extraBurn} kcal</Text>
        <Slider min={0} max={2000} step={250} value={extraBurn} onChange={setExtraBurn} />
      </Stack>
      <TimeSeriesChart
        data={data.actuals}
        series={[{ key: 'trend', label: '7-day trend' }]}
        projection={projection}
        threshold={data.goal}
        format="number"
        unit=" lb"
        height={210}
        caption="Dashed line updates as you adjust weekly activity burn."
      />
    </Stack>
  )
}
`

const LIVING_APP_CODE = `
import { MetricStrip, RingGauge, SankeyChart, Stack, Text } from '@sky/view'

export default function View({ data }: { data: { sankey: { nodes: Array<{ name: string }>; links: Array<{ source: number; target: number; value: number }> } } }) {
  return (
    <Stack gap="md">
      <MetricStrip
        items={[
          { label: 'Daily budget', value: '2,150 kcal', hint: '-500 kcal deficit' },
          { label: 'Adherence', value: '6 / 7 days', tone: 'positive', hint: 'This week' },
          { label: 'Projected May', value: '179.4 lb', tone: 'positive' },
        ]}
      />
      <RingGauge
        items={[
          { label: 'Calories', value: 2090, target: 2150, displayValue: '2,090', subtitle: 'of 2,150 kcal', color: 'teal' },
          { label: 'Protein', value: 182, target: 175, displayValue: '182g', subtitle: '104% hit', color: 'green' },
          { label: 'Workouts', value: 4, target: 4, displayValue: '4 / 4', subtitle: 'Complete', color: 'indigo' },
        ]}
      />
      <Stack gap={4}>
        <Text size="sm" fw={600}>Weekly Energy Balance Flow</Text>
        <SankeyChart data={data.sankey} unit=" kcal" height={220} />
      </Stack>
    </Stack>
  )
}
`

test(
  {
    name: 'Agent Chat inline views, Split Canvas, Keep as App, Agent Apps tab, and global /apps shelf work end to end',
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-chat-apps-e2e-'))
    const notesDir = path.join(root, 'notes')
    const guestAppsDir = path.join(root, 'guest-apps')
    const trashDir = path.join(root, '.trash')
    await mkdir(notesDir, { recursive: true })

    const guestApps = createAppsStore(guestAppsDir, () => '2026-04-01T09:50:00Z')
    await guestApps.save({
      slug: 'weekly-energy-cockpit',
      title: 'Weekly Energy Cockpit',
      summary: 'Macros, adherence rings, and weekly calorie flow updated after every check-in.',
      ownerKey: 'maya',
      ownerName: 'Maya',
      source: 'agent',
      code: LIVING_APP_CODE,
      data: JSON.stringify({
        sankey: {
          nodes: [
            { name: 'Daily Burn (2,650)' },
            { name: 'Protein (720)' },
            { name: 'Carbs & Fat (1,370)' },
            { name: 'Fat Deficit (560)' },
          ],
          links: [
            { source: 0, target: 1, value: 720 },
            { source: 0, target: 2, value: 1370 },
            { source: 0, target: 3, value: 560 },
          ],
        },
      }),
    })

    const turnId = '11111111-1111-4111-8111-111111111111'
    const turnView = {
      title: 'Weekly Cut Projection',
      code: PROJECTION_VIEW_CODE,
      data: JSON.stringify({
        goal: 175,
        actuals: [
          { date: '2026-02-01', trend: 192.4 },
          { date: '2026-02-15', trend: 190.1 },
          { date: '2026-03-01', trend: 187.8 },
          { date: '2026-03-15', trend: 185.9 },
          { date: '2026-04-01', trend: 184.2 },
        ],
      }),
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
            at: '2026-04-01T09:55:00Z',
            text: 'Show my current cut trajectory and how extra cardio shifts June.',
            reply:
              'Your 7-day trend is down 8.2 lb since February. Slide the extra cardio control to see how June moves, or open your refreshed Weekly Energy Cockpit app.',
            view: turnView,
            savedApp: { slug: 'weekly-energy-cockpit', title: 'Weekly Energy Cockpit' },
          },
        ],
      } satisfies AgentChat)
    })
    guestApp.get('/agents/_api/_self/chat/:id/view', (c) => {
      if (c.req.param('id') !== turnId) return c.notFound()
      return c.json({ protocol: 1, agent: 'maya', view: turnView })
    })
    guestApp.get('/agents/_api/_self/apps', async (c) => {
      const list = await guestApps.list()
      return c.json({ protocol: 1, agent: 'maya', apps: list })
    })
    guestApp.get('/agents/_api/_self/apps/:slug', async (c) => {
      const record = await guestApps.get(c.req.param('slug'))
      if (!record) return c.notFound()
      return c.json({ protocol: 1, agent: 'maya', app: record })
    })

    const jpeg = await sharp({ create: { width: 36, height: 18, channels: 3, background: '#2277aa' } })
      .jpeg()
      .toBuffer()
    const sent: AgentMessage[] = []
    guestApp.get('/agents/_api/_self/workspace-photos', (c) => {
      if (c.req.query('slug') !== 'atlas-map' || c.req.query('path')) return c.notFound()
      return c.json({
        protocol: 1,
        agent: 'maya',
        revision: c.req.query('revision'),
        photos: [
          { id: 'map', jpeg: jpeg.toString('base64') },
          { id: 'extra', jpeg: jpeg.toString('base64') },
        ],
      })
    })
    guestApp.post('/agents/_api/_self/chat', async (c) => {
      const input = await c.req.json<AgentMessage>()
      sent.push(input)
      if (sent.length === 1) return c.json({ message: 'Try again.' }, 409)
      return c.json({
        protocol: 1,
        agent: 'maya',
        items: [],
        turns: [
          {
            requestId: input.requestId,
            text: input.text,
            reply: 'Feedback saved.',
            workId: 'atlas',
            at: '2026-04-01T10:00:00Z',
          },
        ],
      })
    })
    const guestServer = serve({ fetch: guestApp.fetch, port: 0, hostname: '127.0.0.1' })
    const guestPort = (guestServer.address() as { port: number }).port

    const agentSummary: AgentSummary = {
      ...pressRelations,
      key: 'maya',
      name: 'Maya',
      role: 'Health & Nutrition Coach',
      registration: 'reg-maya-e2e-1',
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
      withAgent: async (_key: string, fn: (value: AgentSummary) => Promise<string>) => fn(agentSummary),
      assignmentPort: async (_key: string, registration?: string) => {
        if (agentSummary.status === 'stopped') throw new Error('Offline')
        if (registration && registration !== agentSummary.registration) throw new Error('Wrong agent')
        return guestPort
      },
      portrait: async () => null,
    } as unknown as AgentsHost

    const app = createTestHttpApp([notesDir], {
      agents: agentsHost,
      trashDir,
      now: () => new ZonedDateTime({ date: '2026-04-01', time: '10:00', timezone: 'UTC' }),
    })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    const errors: string[] = []
    try {
      // API guard sanity checks: /apps/_api/unknown returns JSON 404, /apps/_api/compile validates TSX
      const unknownApi = await fetch(`${origin}/apps/_api/does-not-exist`)
      const badCompile = await fetch(`${origin}/apps/_api/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: `import fs from 'node:fs'\nexport default function View() { return <div>{String(fs)}</div> }`,
        }),
      })

      browser = await launchSharedBrowser()
      const context = await browser.newContext({ viewport: { width: 1360, height: 920 } })
      const page = await context.newPage()
      page.setDefaultTimeout(12_000)
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

      // 1. Open Agent Chat (/agents/maya): verify inline interactive view + savedApp link
      await page.goto(`${origin}/agents/maya`)
      const inlineCard = page.locator('.sky-inline-view')
      await inlineCard.waitFor()
      const inlineIframe = inlineCard.locator('iframe.sky-view-iframe')
      await inlineIframe.waitFor()
      const sandboxAttr = await inlineIframe.getAttribute('sandbox')
      const inlineFrame = inlineCard.frameLocator('iframe.sky-view-iframe')
      await inlineFrame.getByText('7-day trend').waitFor()
      await inlineFrame.locator('.sky-vk-chart svg path').first().waitFor()
      await inlineFrame.locator('.sky-vk-rings').waitFor()
      await page.locator('.sky-agent-app-link').filter({ hasText: 'Open App · Weekly Energy Cockpit' }).waitFor()

      const isolation = await inlineFrame.locator('#sky-view-root').evaluate(async (_el, hostOrigin: string) => {
        let parentBlocked = false
        try {
          void window.parent.document.title
        } catch {
          parentBlocked = true
        }
        let fetchBlocked = false
        try {
          await fetch(`${hostOrigin}/apps/_api`)
        } catch {
          fetchBlocked = true
        }
        return { origin: window.origin, parentBlocked, fetchBlocked }
      }, origin)

      await maybeScreenshot(page, 'chat-agent-inline-view.png', { animations: 'disabled' })

      // 2. Expand into Split Canvas, keep as App, and open the Kept App on Agent's Apps tab
      await inlineCard.getByRole('button', { name: 'Expand' }).click()
      const splitCanvas = page.locator('.sky-split-canvas')
      await splitCanvas.waitFor()
      await page.locator('.sky-inline-view-pill').filter({ hasText: 'Open in canvas' }).waitFor()
      const splitFrame = splitCanvas.frameLocator('iframe.sky-view-iframe')
      await splitFrame.getByText('184.2 lb').waitFor()
      await splitFrame.locator('.sky-vk-chart svg path').first().waitFor()
      await maybeScreenshot(page, 'chat-agent-split-canvas.png', { animations: 'disabled' })

      await splitCanvas.getByRole('button', { name: 'Keep as App' }).click()
      const openKeptLink = splitCanvas.getByRole('link', { name: /Open App/ })
      await openKeptLink.waitFor()
      await openKeptLink.click()

      await page.locator('.sky-app-detail h1').filter({ hasText: 'Weekly Cut Projection' }).waitFor()
      const keptTitle = await page.title()
      const keptFrame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await keptFrame.getByText('184.2 lb').waitFor()
      await maybeScreenshot(page, 'agent-app-kept-detail.png', { animations: 'disabled' })

      // Move kept app to Trash -> redirects back to /agents/maya/apps and file exists in trashDir
      await page.getByRole('button', { name: 'Move to Trash' }).click()
      await page.getByRole('button', { name: 'Confirm move to Trash' }).click()
      await page.locator('.sky-agent-apps').waitFor()
      const trashEntries = await readdir(trashDir).catch(() => [])

      // 3. Agent Apps shelf (/agents/maya/apps) shows Living App from guest VM
      const shelfTitle = await page.title()
      const livingCard = page.locator('.sky-app-card').filter({ hasText: 'Weekly Energy Cockpit' })
      await livingCard.waitFor()
      await maybeScreenshot(page, 'agent-apps-shelf.png', { animations: 'disabled' })

      // Open Living App detail -> renders SankeyChart + RingGauge inside sandboxed iframe
      await livingCard.click()
      await page.locator('.sky-app-detail h1').filter({ hasText: 'Weekly Energy Cockpit' }).waitFor()
      const livingDetailTitle = await page.title()
      const livingFrame = page.locator('.sky-app-detail').frameLocator('iframe.sky-view-iframe')
      await livingFrame.getByText('Weekly Energy Balance Flow').waitFor()
      await livingFrame.locator('svg path').first().waitFor()
      await maybeScreenshot(page, 'agent-app-living-detail.png', { animations: 'disabled' })

      // 4. Global /apps shelf via sidebar navigation
      await page.locator('nav.sky-side a', { hasText: 'Apps' }).click()
      await page.locator('.sky-apps-head h1').filter({ hasText: 'Apps' }).waitFor()
      const globalTitle = await page.title()
      await page.locator('.sky-app-card').filter({ hasText: 'Weekly Energy Cockpit' }).waitFor()
      await maybeScreenshot(page, 'global-apps-shelf.png', { animations: 'disabled' })

      // 5. Mobile 390x844 layout checks (zero horizontal overflow)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/apps`)
      await page.locator('.sky-app-card').filter({ hasText: 'Weekly Energy Cockpit' }).waitFor()
      const mobileShelfOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      await page.goto(`${origin}/agents/maya/apps/weekly-energy-cockpit`)
      await page.locator('.sky-app-detail h1').waitFor()
      await page
        .locator('.sky-app-detail')
        .frameLocator('iframe.sky-view-iframe')
        .getByText('Weekly Energy Balance Flow')
        .waitFor()
      await maybeScreenshot(page, 'mobile-apps-detail.png', { animations: 'disabled' })
      const mobileDetailOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      const review = await guestApps.save(
        {
          slug: 'atlas-map',
          title: 'Atlas Map',
          source: 'agent',
          ownerKey: 'maya',
          ownerName: 'Maya',
          code: `
          import {useSkyView} from '@sky/view'
          export default function View({photos}) {
            const {setAnswer}=useSkyView()
            return <div>
              {photos.map && <img src={photos.map.src} alt="Map preview" />}
              {photos.extra && <p>Unexpected photo</p>}
              <button onClick={()=>setAnswer({text:'Map A — keep',label:'Untrusted label'})}>Keep</button>
            </div>
          }
        `,
        },
        { id: 'atlas', workspacePhotos: [{ id: 'map', path: 'example.jpg', version: 'a'.repeat(64) }] },
      )
      await page.goto(origin + '/agents/maya/apps/atlas-map')
      const reviewFrame = page.frameLocator('.sky-app-detail iframe')
      const width = await reviewFrame
        .getByAltText('Map preview')
        .evaluate((node) => (node as HTMLImageElement).naturalWidth)
      await reviewFrame.getByRole('button', { name: 'Keep' }).click()
      await page.locator('.sky-app-feedback').getByText('Map A — keep').waitFor()
      const before = sent.length
      const confirm = page.getByRole('button', { name: 'Send to Maya' })
      await confirm.click()
      await page.locator('.sky-app-feedback [role="alert"]').waitFor()
      await confirm.click()
      await page.getByText('Sent to Maya').waitFor()
      const reviewTitle = await page.title()
      const leaked = await reviewFrame.getByText('Unexpected photo').count()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      await page.goBack()
      await page.locator('.sky-app-detail h1').filter({ hasText: 'Weekly Energy Cockpit' }).waitFor()
      await page.goForward()
      await page.locator('.sky-app-detail h1').filter({ hasText: 'Atlas Map' }).waitFor()
      assert({
        given: 'a sandboxed app, a failed delivery, retry and mobile history navigation',
        should: 'display only published photos and send the visible answer once confirmed with a stable retry ID',
        actual: [
          width,
          leaked,
          before,
          sent.length,
          sent[0]?.requestId === sent[1]?.requestId,
          sent[0]?.text,
          sent[0]?.app?.revision === review.revision,
          sent[0]?.app?.slug,
          overflow,
          reviewTitle.includes('Atlas Map'),
          (await page.title()) === reviewTitle,
        ],
        expected: [36, 0, 0, 2, true, 'Map A — keep', true, 'atlas-map', false, true, true],
      })

      // A decision rendered by Sky is a single explicit click. No draft or sandbox message sends it.
      const routes = await guestApps.save(
        {
          slug: 'route-review',
          title: 'Route Review',
          source: 'agent',
          ownerKey: 'maya',
          code: `import {useEffect} from 'react'
import {useSkyView,Title,Card,Text} from '@sky/view'
export default function View({data}){
 const {choices,showChoices}=useSkyView()
 const route=data.routes.find(r=>!choices[r.id])
 useEffect(()=>{showChoices(route ? {id:route.id,title:route.name,options:['Keep','Skip']} : null)},[route,showChoices])
 return route ? <Card><Text>Route {route.id} of 2</Text><Title order={2}>{route.name}</Title><Text>{route.description}</Text></Card>:<p>Review complete</p>
}`,
          data: '{"routes":[{"id":"1","name":"Cedar Grove","description":"A quiet woodland loop, 2 miles."},{"id":"2","name":"Lake Path","description":"A paved trail with open views, 3 miles."}]}',
        },
        { id: 'atlas' },
      )
      const choiceUrl = origin + '/agents/maya/apps/' + routes.slug
      await page.goto(choiceUrl)
      const options = page.locator('.sky-app-choices')
      await options.getByText('Cedar Grove').waitFor()
      const priorSent = sent.length
      await options.getByRole('button', { name: 'Skip' }).click()
      await options.getByText('Lake Path').waitFor()
      await options.getByText('Saved', { exact: true }).waitFor()
      const firstChoiceCount = sent.length
      await page.reload()
      await options.getByText('Lake Path').waitFor()
      await options.getByRole('button', { name: 'Keep' }).click()
      await page.frameLocator('.sky-app-detail iframe').getByText('Review complete').waitFor()
      await options.getByText('Saved', { exact: true }).waitFor()
      await options.getByRole('button', { name: 'Undo' }).click()
      await options.getByText('Lake Path').waitFor()
      await options.getByText('Saved', { exact: true }).waitFor()
      assert({
        given: 'three individual actions, including a reload and undo',
        should: 'advance the review, persist decisions, deliver only the changed item and show no batch prompt',
        actual: [
          firstChoiceCount - priorSent,
          sent.slice(priorSent).map((entry) => JSON.parse(entry.text).item),
          sent.slice(priorSent).map((entry) => JSON.parse(entry.text).choice),
          await page.locator('.sky-app-feedback').count(),
        ],
        expected: [1, ['1', '2', '2'], ['Skip', 'Keep', null], 0],
      })
      agentSummary.status = 'stopped'
      const offline = await fetch(origin + '/apps/_api/agent/maya/atlas-map/view').then((response) => response.json())
      const shelf = await fetch(origin + '/apps/_api?owner=maya').then((response) => response.json())
      const choices = await fetch(origin + '/apps/_api/agent/maya/route-review/view').then((response) =>
        response.json(),
      )
      const priorDecisions = sent.length
      await page.reload()
      await page.getByText('Saved copy', { exact: true }).first().waitFor()
      await options.getByText('Lake Path').waitFor()
      await options.getByRole('button', { name: 'Keep' }).click()
      await page.frameLocator('.sky-app-detail iframe').getByText('Review complete').waitFor()
      await options.getByRole('alert').waitFor()
      const savedWhileOffline = sent.length === priorDecisions
      const changed = await guestApps.save(
        {
          slug: routes.slug,
          title: 'Trail Choices',
          code: routes.code,
          data: routes.data + ' ',
          ownerKey: 'maya',
          source: 'agent',
        },
        { id: 'atlas' },
      )
      agentSummary.status = 'running'
      await page.reload()
      await page.getByRole('heading', { name: changed.title }).first().waitFor()
      await options.getByText('Saved', { exact: true }).waitFor()
      await page.frameLocator('.sky-app-detail iframe').getByText('Review complete').waitFor()
      assert({
        given: 'the VM reconnects with a new version after the owner selected an option offline',
        should: 'deliver the historical choice once, preserve progress and use the new title at the existing URL',
        actual: [
          savedWhileOffline,
          sent.length - priorDecisions,
          sent.at(-1)?.app?.revision,
          changed.revision !== routes.revision,
          page.url() === choiceUrl,
          (await page.title()).includes(changed.title),
        ],
        expected: [true, 1, routes.revision, true, true, true],
      })
      assert({
        given: 'an offline agent after a publication, photo preview and item decisions',
        should: 'retain the shelf and choices while withholding photos that require a current grant',
        actual: [
          offline.offline,
          !!offline.photos.map,
          shelf.items.some((app: { slug: string; offline?: boolean }) => app.slug === routes.slug && app.offline),
          choices.feedback.state.choices,
        ],
        expected: [true, false, true, { '1': 'Skip' }],
      })

      await page.goto(`${origin}/agents/maya`)
      await page.locator('.sky-inline-view').waitFor()
      await page.locator('.sky-inline-view').getByRole('button', { name: 'Expand' }).click()
      await page.locator('.sky-split-canvas').waitFor()
      const mobileSplitOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      assert({
        given:
          'Agent Chat inline views, Split Canvas, Keep as App, Trash recovery, Agent Apps tab, and global /apps shelf',
        should:
          'enforce iframe sandboxing, graduate Chat views to persistent Apps, trash safely, sync browser titles, and avoid errors or mobile overflow',
        actual: {
          unknownApiStatus: unknownApi.status,
          unknownApiJson: unknownApi.headers.get('content-type')?.includes('application/json'),
          badCompileStatus: badCompile.status,
          sandboxAttr,
          isolation,
          keptTitle,
          shelfTitle,
          livingDetailTitle,
          globalTitle,
          trashedFiles: trashEntries.length,
          mobileShelfOverflow,
          mobileDetailOverflow,
          mobileSplitOverflow,
          errors,
        },
        expected: {
          unknownApiStatus: 404,
          unknownApiJson: true,
          badCompileStatus: 422,
          sandboxAttr: 'allow-scripts',
          isolation: { origin: 'null', parentBlocked: true, fetchBlocked: true },
          keptTitle: 'sky · Weekly Cut Projection · Maya · Agents',
          shelfTitle: 'sky · Apps · Maya · Agents',
          livingDetailTitle: 'sky · Weekly Energy Cockpit · Maya · Agents',
          globalTitle: 'sky · Apps',
          trashedFiles: 1,
          mobileShelfOverflow: false,
          mobileDetailOverflow: false,
          mobileSplitOverflow: false,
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
