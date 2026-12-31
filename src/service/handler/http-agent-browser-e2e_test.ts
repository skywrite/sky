import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { AgentsHost } from '#lib/agents/host.ts'
import { waitForPerson } from '#lib/agents/payments.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { replyDay } from '#lib/needsResponse/replyTestHelpers.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { browserHandoffRoutes, liveHandoffs } from './agents/browserHandoff.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'

const origin = 'https://store.example.org'
const fieldOrigin = 'https://verify.example.org'

test(
  { name: 'A VM tab can wait for verification in Needs You without Work or a payment action', timeout: 60_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'sky-live-verification-'))
    const file = join(root, 'time', dayFile(replyDay))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n')
    const vm = new Hono()
    const guest = { identity: () => ({ name: 'Atlas' }) } as unknown as AgentsHost
    vm.route(
      '/agents/_api',
      browserHandoffRoutes(guest, async (c) => c.notFound()),
    )
    vm.get('/agents/_api/_self/assignments', (c) => c.json({ protocol: 1, agent: 'atlas', items: [] }))
    const guestServer = serve({ fetch: vm.fetch, hostname: '127.0.0.1', port: 0 })
    const address = guestServer.address()
    if (!address || typeof address === 'string') throw new Error('Missing guest address')
    const agent: AgentSummary = {
      ...pressRelations,
      name: 'Atlas',
      key: 'atlas',
      registration: 'atlas-1',
      port: address.port,
      timezone: 'UTC',
      status: 'running',
      message: 'Ready',
    }
    const agents = {
      identity: () => undefined,
      requireOwner: () => {},
      list: async () => ({ agents: [agent], available: true, timezone: 'UTC' }),
      withAgent: async (_key: string, callback: (current: AgentSummary) => Promise<boolean>) => callback(agent),
      assignmentPort: async (key: string, registration?: string) => {
        if (key !== agent.key || (registration && registration !== agent.registration)) throw new Error('Agent changed')
        return agent.port
      },
    } as unknown as AgentsHost
    const app = createTestHttpApp([join(root, 'time')], {
      agents,
      now: () => new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
    })
    const parent = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const parentAddress = parent.address()
      if (!parentAddress || typeof parentAddress === 'string') throw new Error('Missing test address')
      const base = 'http://127.0.0.1:' + parentAddress.port
      browser = await launchSharedBrowser()
      const page = await browser.newPage()
      const checkout = await browser.newPage()
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      const posted: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      page.on('request', (req) => {
        if (req.method() === 'POST') posted.push(req.postData() ?? '')
      })
      await checkout.route('**/*', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: route.request().url().startsWith(fieldOrigin)
            ? '<input autocomplete="one-time-code" oninput="document.title=String(this.value.length)">'
            : '<iframe src="' +
              fieldOrigin +
              '/challenge?private=1"></iframe><button onclick="document.title=\'submit\'">Submit</button>',
        }),
      )
      await checkout.goto(origin + '/cart?private=1')
      const send = async (command: unknown) => {
        const res = await fetch('http://127.0.0.1:' + agent.port + '/agents/_api/_self/browser-handoffs/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        })
        if (!res.ok) throw new Error('Session unavailable')
        return res.json()
      }
      async function ready() {
        for (let i = 0; i < 100; i++) {
          if ((await liveHandoffs(agent)).length === 1) return
          await new Promise((resolve) => setTimeout(resolve, 40))
        }
        throw new Error('The waiting tab did not appear.')
      }
      const waiting = waitForPerson(checkout, { origin, fieldOrigin }, send)
      await ready()
      await page.goto(base + '/needs-you')
      const verify = page.getByRole('button', { name: 'Verify', exact: true })
      await verify.click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText(origin, { exact: true }).waitFor()
      const code = '030182'
      await dialog.getByLabel('Verification code').fill(code)
      const sent = page.waitForResponse((res) => res.url().endsWith('/atlas/browser-handoffs'))
      await dialog.getByRole('button', { name: 'Enter code' }).click()
      const result = await waiting
      const delivery = await sent
      const field = checkout.frameLocator('iframe').locator('input')
      assert({
        given: 'the owner enters a code for an embedded provider on a live checkout',
        should:
          'edit only the original input once, without a plaintext POST, permission, submission or a cached request',
        actual: [
          delivery.status(),
          result.continued,
          result.note.includes('no permission'),
          (await field.inputValue()) === code,
          await checkout.frames()[1].title(),
          await checkout.title(),
          JSON.stringify([result, posted]).includes(code),
          posted.some((text) => text.includes('"sealed"')),
          (await liveHandoffs(agent)).length,
        ],
        expected: [200, true, true, true, '6', '', false, true, 0],
      })
      await dialog.waitFor({ state: 'hidden' })
      const external = waitForPerson(checkout, { origin, mode: 'external' }, send)
      await ready()
      await page.goto(base + '/agents/atlas/needs-you')
      await page.getByRole('heading', { name: /Browser Verification/ }).waitFor()
      await verify.click()
      await dialog.getByRole('button', { name: 'Stop verification' }).click()
      assert({
        given: 'the owner stops a phone verification from the agent page',
        should: 'release the waiter without permission or any remaining request',
        actual: [(await external).continued, await liveHandoffs(agent), errors],
        expected: [false, [], []],
      })
      await field.fill('')
      const interrupted = waitForPerson(checkout, { origin, fieldOrigin }, send)
      await ready()
      await checkout.reload()
      assert({
        given: 'the same URL opens a replacement document',
        should: 'retire the old request and leave the new tab untouched',
        actual: [(await interrupted).continued, await liveHandoffs(agent), await field.inputValue()],
        expected: [false, [], ''],
      })
      await checkout.setContent(
        '<div><input maxlength="1" autocomplete="one-time-code">' +
          '<input maxlength="1" inputmode="numeric">'.repeat(5) +
          '</div>',
      )
      const split = waitForPerson(checkout, { origin }, send)
      await ready()
      await page.goto(base + '/agents/atlas/needs-you')
      await verify.click()
      await dialog.getByLabel('Verification code').fill('012')
      await dialog.getByRole('button', { name: 'Enter code' }).click()
      await dialog.getByRole('alert').filter({ hasText: '6 digits' }).waitFor()
      await dialog.getByLabel('Verification code').fill(code)
      await dialog.getByRole('button', { name: 'Enter code' }).click()
      assert({
        given: 'a single group of verification boxes and an incomplete code corrected on the owner side',
        should: 'send only the complete code and keep the leading zero',
        actual: [
          (await split).continued,
          await checkout
            .locator('input')
            .evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value).join('')),
          posted.filter((data) => data.includes('"sealed"')).length,
        ],
        expected: [true, code, 2],
      })
      await checkout.setContent('<input autocomplete="one-time-code"><input name="otp">')
      let calls = 0
      const unused = async () => {
        calls++
        throw new Error()
      }
      const ambiguous = await waitForPerson(checkout, { origin }, unused)
      const different = await waitForPerson(checkout, { origin: fieldOrigin }, unused)
      await checkout.setContent('<input name="code"><input id="otp" autocomplete="cc-csc"><input name="otp" hidden>')
      const hidden = await waitForPerson(checkout, { origin }, unused)
      assert({
        given: 'ambiguous challenges, another origin, a hidden field and a card security code',
        should: 'avoid even opening a request',
        actual: [ambiguous.continued, different.continued, hidden.continued, calls],
        expected: [false, false, false, 0],
      })
      await checkout.setContent('<input name="otp">')
      const replaced = waitForPerson(checkout, { origin }, send)
      await ready()
      await checkout.locator('input').evaluate((element) => element.replaceWith(element.cloneNode()))
      assert({
        given: 'a new control replaces the original one inside the same document',
        should: 'retire the old request even when the selector still matches',
        actual: [(await replaced).continued, await liveHandoffs(agent)],
        expected: [false, []],
      })
    } finally {
      await browser?.close()
      for (const server of [parent, guestServer]) {
        if ('closeAllConnections' in server) server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
      await rm(root, { recursive: true, force: true })
    }
  },
)
