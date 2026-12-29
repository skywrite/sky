import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import sharp from 'sharp'
import type { AgentChat, AssignmentCommand, AssignmentDetails, AssignmentReport } from '#lib/agents/assignments.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const REVIEW_DECK_CODE = `
import { useState } from 'react'
import { ReviewDeck, useSkyView } from '@sky/view'

export default function View({ data }: { data: { items: Array<{ id: string; title: string; retailer: string; price: string; stock: string; concerns?: string; photoId?: string }> } }) {
  const { setAnswer, clearAnswer } = useSkyView()
  const [choices, setChoices] = useState<Record<string, string | undefined>>({})

  const handleChange = (id: string, value: string | undefined) => {
    const next = { ...choices, [id]: value }
    setChoices(next)
    const entries = Object.entries(next).filter((pair): pair is [string, string] => Boolean(pair[1]))
    if (!entries.length) {
      clearAnswer()
      return
    }
    setAnswer({
      label: 'Send ' + entries.length + (entries.length === 1 ? ' choice' : ' choices'),
      text: entries.map(([itemId, picked]) => itemId + ': ' + picked).join('; '),
      ready: true,
    })
  }

  return (
    <ReviewDeck
      items={data.items}
      choices={choices}
      onChange={handleChange}
    />
  )
}
`

const ORDER_AND_CHART_CODE = `
import { useEffect, useState } from 'react'
import { OrderSummary, SegmentedControl, Stack, TimeSeriesChart, useSkyView } from '@sky/view'

export default function View({ data }: { data: { series: Array<{ date: string; label: string; planned: number; delayed: number }> } }) {
  const { setAnswer } = useSkyView()
  const [timing, setTiming] = useState('approve-standard')

  useEffect(() => {
    setAnswer({
      label: timing === 'approve-standard' ? 'Confirm $204.50 order' : 'Hold for next month',
      text: timing === 'approve-standard' ? 'Confirm order total $204.50 (standard shipping).' : 'Hold purchase until next month.',
      ready: true,
    })
  }, [timing, setAnswer])

  return (
    <Stack gap="md">
      <OrderSummary
        title="Solstice Teak Rail Table"
        retailer="Nordic Porch Co."
        variant="Natural teak · 24 in"
        photoId="p1"
        stockStatus="In stock"
        lines={[
          { label: 'Item price', value: '$189.00' },
          { label: 'Shipping', value: '$0.00' },
          { label: 'Estimated tax', value: '$15.50' },
        ]}
        total="$204.50"
        totalInspect={{
          title: 'Final order total',
          value: '$204.50',
          summary: 'Checked on Nordic Porch Co. checkout summary before taxes finalize.',
          formula: '$189.00 item + $0.00 free shipping + $15.50 estimated tax = $204.50',
          source: 'Nordic Porch Co. product page',
          checkedAt: 'Today · 5 min ago',
          diff: {
            label: 'Listed price update',
            before: '$179.00',
            after: '$189.00 (+$10.00)',
            note: 'Seasonal price increase since screenshot was saved.',
          },
        }}
        flags={['Clamp opens to 3.2 in — confirm railing width before ordering.']}
      />
      <SegmentedControl
        value={timing}
        onChange={setTiming}
        data={[
          { label: 'Order now · $204.50', value: 'approve-standard' },
          { label: 'Hold until next month', value: 'hold' },
        ]}
      />
      <TimeSeriesChart
        data={data.series}
        series={[
          { key: 'planned', label: 'Planned budget' },
          { key: 'delayed', label: 'Delayed', dashed: true },
        ]}
        threshold={500}
        height={180}
        caption="Monthly discretionary budget after order."
      />
    </Stack>
  )
}
`

test(
  {
    name: 'Needs You renders interactive sandboxed React views on both global Needs You and the agent tab',
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-ny-views-e2e-'))
    const notesDir = path.join(root, 'notes')
    await mkdir(notesDir, { recursive: true })

    const sampleJpeg = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 176, g: 132, b: 92 } },
    })
      .jpeg()
      .toBuffer()

    const revDeck = '1'.repeat(64)
    const steerDeck = '2'.repeat(64)
    const revOrder = '3'.repeat(64)
    const registration = 'reg-views-test-1'

    let deckAnswered = false
    let orderAnswered = false
    const receivedChat: Array<{ text: string; replyTo?: { id: string; revision: string }; asFeedback?: boolean }> = []
    const receivedCommands: AssignmentCommand[] = []

    const deckDetails = (): AssignmentDetails => ({
      id: 'photo-batch-1',
      title: 'Saved Balcony Screenshots',
      requestAtUTC: '2026-04-01 08:43',
      status: 'working',
      revision: revDeck,
      steeringRevision: steerDeck,
      summary: 'Reviewed 2 balcony railing screenshots with retailer matches and pricing.',
      brief: 'Organize saved screenshots and surface buy or pass decisions.',
      feedback: '',
      draft: '',
      hasOpenInvitation: !deckAnswered,
      hasView: !deckAnswered,
      requestCategory: 'decision',
      openQuestion: 'Which of these 2 railing tables should I pursue?',
      preview: deckAnswered
        ? undefined
        : {
            category: 'decision',
            summary: 'Reviewed 2 balcony railing screenshots.',
            question: 'Which of these 2 railing tables should I pursue?',
            view: {
              title: 'Balcony Railing Picks',
              code: REVIEW_DECK_CODE,
              data: JSON.stringify({
                items: [
                  {
                    id: 'solstice-table',
                    title: 'Solstice Teak Rail Table',
                    retailer: 'Nordic Porch Co.',
                    price: '$189',
                    stock: 'In stock',
                    concerns: 'Verify 2.5 in railing thickness.',
                    photoId: 'p1',
                  },
                  {
                    id: 'kova-shelf',
                    title: 'Kova Olive Clip Shelf',
                    retailer: 'Atelier Terrace',
                    price: '$142',
                    stock: 'Low stock',
                    concerns: 'Max clamp width is 2.2 in.',
                    photoId: 'p2',
                  },
                ],
              }),
              workspacePhotos: [
                { id: 'p1', path: 'atlas-1.jpg', version: 'a'.repeat(64), alt: 'Solstice table' },
                { id: 'p2', path: 'atlas-2.jpg', version: 'b'.repeat(64), alt: 'Kova shelf' },
              ],
            },
          },
    })

    const orderDetails = (): AssignmentDetails => ({
      id: 'order-confirm-1',
      title: 'Confirm Solstice Rail Table Order',
      status: orderAnswered ? 'queued' : 'waiting',
      revision: revOrder,
      summary: 'Ready to order Solstice Teak Rail Table for $204.50 total — confirm before checkout?',
      brief: 'Confirm final order total before purchasing.',
      feedback: '',
      draft: 'Solstice Teak Rail Table · Nordic Porch Co. · $204.50 total.',
      hasView: !orderAnswered,
      requestCategory: 'decision',
      view: orderAnswered
        ? undefined
        : {
            title: 'Order Total Confirmation',
            code: ORDER_AND_CHART_CODE,
            data: JSON.stringify({
              series: [
                { date: '2026-04-01', label: 'Apr', planned: 1200, delayed: 1400 },
                { date: '2026-05-01', label: 'May', planned: 950, delayed: 1150 },
                { date: '2026-06-01', label: 'Jun', planned: 745, delayed: 950 },
                { date: '2026-07-01', label: 'Jul', planned: 620, delayed: 825 },
              ],
            }),
            photos: [{ id: 'p1', folder: 'Saved-Shots', path: 'balcony-1.jpg', alt: 'Solstice table' }],
          },
    })

    const buildReport = (selectedId?: string): AssignmentReport => {
      const all = [deckDetails(), orderDetails()]
      const items = all.map(
        ({ brief: _b, feedback: _f, draft: _d, steeringRevision: _s, preview: _p, view: _v, ...rest }) => rest,
      )
      const selected = selectedId ? all.find((a) => a.id === selectedId) : undefined
      return { protocol: 1, agent: 'atlas', items, selected }
    }

    const guestApp = new Hono()
    guestApp.get('/agents/_api/_self/workspace-photos', (c) => {
      const { id, revision, photo } = c.req.query()
      if (id !== 'photo-batch-1' || revision !== steerDeck || c.req.query('path')) return c.notFound()
      return c.json({
        protocol: 1,
        agent: 'atlas',
        revision,
        photos: (photo ? [photo] : ['p1', 'p2']).map((id) => ({ id, jpeg: sampleJpeg.toString('base64') })),
      })
    })
    guestApp.get('/agents/_api/_self/assignments', (c) => {
      if (c.req.query('check') === '1') return c.json({ protocol: 1, agent: 'atlas', items: [] })
      if (c.req.query('history') === '1') return c.json({ protocol: 1, agent: 'atlas', items: [], requestHistory: [] })
      return c.json(buildReport(c.req.query('id')))
    })
    guestApp.post('/agents/_api/_self/assignments', async (c) => {
      const cmd = (await c.req.json()) as AssignmentCommand
      receivedCommands.push(cmd)
      if (cmd.action === 'revise' && cmd.id === 'order-confirm-1') orderAnswered = true
      return c.json(buildReport('id' in cmd ? cmd.id : undefined))
    })
    guestApp.get('/agents/_api/_self/chat', (c) => {
      if (c.req.query('check') === '1') return c.json({ protocol: 1, agent: 'atlas', items: [], turns: [] })
      return c.json({ ...buildReport(), turns: [] } satisfies AgentChat)
    })
    guestApp.post('/agents/_api/_self/chat', async (c) => {
      const msg = (await c.req.json()) as {
        requestId: string
        text: string
        replyTo?: { id: string; revision: string }
        asFeedback?: boolean
      }
      receivedChat.push({ text: msg.text, replyTo: msg.replyTo, asFeedback: msg.asFeedback })
      if (msg.replyTo?.id === 'photo-batch-1') deckAnswered = true
      return c.json({
        ...buildReport(msg.replyTo?.id),
        turns: [{ requestId: msg.requestId, at: '2026-04-01T10:00:00Z', text: msg.text, reply: 'Got it.' }],
      } satisfies AgentChat)
    })

    const guestServer = serve({ fetch: guestApp.fetch, port: 0, hostname: '127.0.0.1' })
    const guestPort = (guestServer.address() as { port: number }).port

    const agentSummary: AgentSummary = {
      ...pressRelations,
      key: 'atlas',
      name: 'Atlas',
      role: 'Research Assistant',
      registration,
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
      workspace: {
        reportPhoto: async (_key: string, folder: string, rel: string) =>
          folder === 'Saved-Shots' && rel.endsWith('.jpg') ? sampleJpeg : undefined,
      },
    } as unknown as AgentsHost

    const app = createTestHttpApp([notesDir], {
      agents: agentsHost,
      now: () => new ZonedDateTime({ date: '2026-04-01', time: '10:00', timezone: 'UTC' }),
    })
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    let browser: Awaited<ReturnType<typeof launchSharedBrowser>> | undefined
    const errors: string[] = []
    try {
      browser = await launchSharedBrowser()
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
      const page = await context.newPage()
      page.setDefaultTimeout(10_000)
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

      const row = (text: string) => page.locator('.sky-ny-row').filter({ hasText: text })
      await page.goto(`${origin}/agents/atlas/needs-you`)
      const list = page.getByRole('region', { name: 'Needs You', exact: true })
      await list.getByRole('heading', { name: /Ready for Review.*2/ }).waitFor()
      const sample = row('Balcony Railing Picks')
      await sample.getByText('2 items', { exact: true }).waitFor()
      const cover = sample.locator('img')
      await cover.evaluate((photo: HTMLImageElement) => photo.decode())
      const title = await page.title()
      const photoQuery = new URL((await cover.getAttribute('src'))!, origin).searchParams
      const invalid = new URLSearchParams(photoQuery)
      invalid.set('revision', revOrder)
      const stale = await page.request.get(origin + '/agents/_api/atlas/assignments/photo?' + invalid)
      const invalidPath = new URLSearchParams(photoQuery)
      invalidPath.set('path', 'other.jpg')
      const arbitrary = await page.request.get(origin + '/agents/_api/atlas/assignments/photo?' + invalidPath)
      await maybeScreenshot(page, 'agent-review-list.png', { animations: 'disabled' })
      await page.setViewportSize({ width: 390, height: 844 })
      await maybeScreenshot(page, 'agent-review-mobile.png', { animations: 'disabled' })
      assert({
        given: 'two interactive requests with linked and workspace images and only one list of items',
        should:
          'show the item count and the matching photo without running the view or accepting a stale revision or a path',
        actual: [
          title,
          photoQuery.get('revision'),
          stale.status(),
          arbitrary.status(),
          await list.locator('iframe').count(),
          await list.getByText('2 items').count(),
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          receivedChat.length,
          receivedCommands.length,
        ],
        expected: ['sky · Needs You · Atlas · Agents', steerDeck, 404, 404, 0, 1, true, 0, 0],
      })
      await page.setViewportSize({ width: 1280, height: 900 })
      await sample.getByRole('button', { name: 'Review' }).click()
      const panel = page.locator('.mantine-Modal-content')
      await panel.locator('iframe.sky-view-iframe').waitFor()
      const opened = page.url()
      const openedTitle = await page.title()
      assert({
        given: 'an open question on a review that is still in progress',
        should: 'keep the time visible in the agent list and in the review',
        actual: [
          await sample.locator('time').getAttribute('datetime'),
          await panel.locator('.sky-ny-request-time').innerText(),
        ],
        expected: ['2026-04-01T08:43', 'Requested 2026-04-01 08:43'],
      })
      await page.goBack()
      await panel.waitFor({ state: 'hidden' })
      const closedTitle = await page.title()
      await page.goForward()
      await panel.locator('iframe.sky-view-iframe').waitFor()
      assert({
        given: 'a review opened from the agent and revisited with browser history',
        should: 'keep the request address and the tab title in sync with the visible review',
        actual: [
          opened.includes('?request='),
          openedTitle.includes('Which of these 2 railing tables'),
          closedTitle,
          page.url(),
          await page.title(),
        ],
        expected: [true, true, title, opened, openedTitle],
      })

      // 1. Global Needs You: open the interactive ReviewDeck invitation directly in Needs You
      await page.goto(`${origin}/needs-you`)
      await row('Which of these 2 railing tables').waitFor()
      await row('Which of these 2 railing tables').getByRole('button', { name: 'Review', exact: true }).click()

      const dialog = page.locator('.mantine-Modal-content')
      const iframe = dialog.locator('iframe.sky-view-iframe')
      await iframe.waitFor()
      const sandboxAttr = await iframe.getAttribute('sandbox')
      const frame = page.frameLocator('iframe.sky-view-iframe')
      await frame.getByText('Solstice Teak Rail Table').waitFor()

      // Verify proxied photo loaded and sandbox blocks both parent DOM access and outbound fetches
      const photoLoaded = await frame
        .locator('.sky-vk-photo-stage img')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
      const isolation = await frame.locator('#sky-view-root').evaluate(async (_el, hostOrigin: string) => {
        let parentBlocked = false
        try {
          void window.parent.document.title
        } catch {
          parentBlocked = true
        }
        let fetchBlocked = false
        try {
          await fetch(`${hostOrigin}/needs-you/_api`)
        } catch {
          fetchBlocked = true
        }
        return { origin: window.origin, parentBlocked, fetchBlocked }
      }, origin)

      // Pick Buy on item 1 (auto-advances to item 2), then Pass on item 2
      await frame.getByRole('button', { name: 'Buy', exact: true }).click()
      await frame.getByText('Kova Olive Clip Shelf').waitFor()
      await frame.getByRole('button', { name: 'Pass', exact: true }).click()
      await maybeScreenshot(page, 'needs-you-review-deck.png', { animations: 'disabled' })

      // Trusted host button updated its label and commits the choices
      const sendBtn = dialog.getByRole('button', { name: 'Send 2 choices', exact: true })
      await sendBtn.waitFor()
      await sendBtn.click()
      await dialog.waitFor({ state: 'hidden' })
      await page.locator('.sky-ny-done').filter({ hasText: 'Atlas received your choices' }).waitFor()

      // 2. Agent's Needs You tab (/agents/atlas/needs-you): open OrderSummary + Chart + host Inspector Drawer
      await page.goto(`${origin}/agents/atlas/needs-you`)
      await row('Ready to order Solstice Teak Rail Table').waitFor()
      await row('Ready to order Solstice Teak Rail Table').getByRole('button', { name: 'Review' }).click()

      await iframe.waitFor()
      await frame.getByText('Final order total').waitFor()
      await frame.locator('.sky-vk-chart svg path').first().waitFor()
      await maybeScreenshot(page, 'needs-you-order-view.png', { animations: 'disabled' })

      // Click dashed inspectable value inside iframe -> opens Sky's native host Inspector Drawer
      await frame.getByRole('button', { name: '$204.50' }).click()
      const drawer = page.locator('.mantine-Drawer-content')
      await drawer.getByText('Listed price update').waitFor()
      await maybeScreenshot(page, 'needs-you-order-inspector.png', { animations: 'disabled' })
      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'hidden' })

      // Confirm order via Sky's trusted host button
      await dialog.getByRole('button', { name: 'Confirm $204.50 order', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })

      // 3. Mobile 390px layout sanity check (zero horizontal overflow)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/needs-you`)
      await page.waitForTimeout(200)
      const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

      assert({
        given: 'interactive agent views opened from global Needs You and the agent Needs You tab',
        should:
          'enforce sandbox="allow-scripts", load host-proxied photos, bridge Inspector Drawer and host confirm actions, and leave zero errors or mobile overflow',
        actual: {
          sandboxAttr,
          photoLoaded,
          isolation,
          receivedChat,
          receivedCommands,
          mobileOverflow,
          errors,
        },
        expected: {
          sandboxAttr: 'allow-scripts',
          photoLoaded: true,
          isolation: { origin: 'null', parentBlocked: true, fetchBlocked: true },
          receivedChat: [
            {
              text: 'solstice-table: buy; kova-shelf: pass',
              replyTo: { id: 'photo-batch-1', revision: steerDeck },
              asFeedback: true,
            },
          ],
          receivedCommands: [
            {
              action: 'revise',
              id: 'order-confirm-1',
              revision: revOrder,
              feedback: 'Confirm order total $204.50 (standard shipping).',
            },
          ],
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
