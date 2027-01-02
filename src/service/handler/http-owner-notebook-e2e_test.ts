import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { broker } from '#lib/agents/broker/dispatch.ts'
import { createBrokerManager } from '#lib/agents/broker/manager.ts'
import { monitor } from '#lib/agents/broker/monitor.ts'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import { brokerOwnerNotebook, readOwnerDocuments } from '#lib/agents/ownerNotebook.ts'
import { runningMachine } from '#lib/agents/runtime.ts'
import { pressRelations } from '#lib/agents/types.ts'
import { ownerNotebookRoots } from '#shared/config/notebookRoots.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'Resources changes owner notebook sharing for a running agent, with separate permissions for About Me and Soul',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 35000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'sky-owner-resources-'))
    const key = 'atlas'
    const roots = {
      DIR_SKY_LOCAL: join(root, 'agents', key),
      DIR_BASE: join(root, 'guest/Sky'),
      DIR_USER_DATA: join(root, 'guest/Sky-Data'),
    }
    const config = { DIR_SKY_LOCAL: root, DIR_BASE: join(root, 'notebook'), agentRoots: () => roots }
    const record = { ...pressRelations, key, name: 'Atlas', port: 19000, timezone: 'UTC' }
    await mkdir(roots.DIR_SKY_LOCAL, { recursive: true })
    await mkdir(join(config.DIR_BASE, 'me'), { recursive: true })
    await writeFile(join(roots.DIR_SKY_LOCAL, 'agent.json'), JSON.stringify(record))
    await writeFile(join(config.DIR_BASE, 'me', 'about.md'), '---\nname: Jane Doe\n---')
    await writeFile(join(config.DIR_BASE, 'me', 'soul.md'), 'Check the sources.')
    const agents: AgentsHost = createAgentsHost(config)
    const registration = await agents.withAgent(key, async (r) => r.registration)
    agents.list = async () => ({
      agents: [{ ...record, registration, status: 'running', message: 'Ready' }],
      available: true,
      timezone: 'UTC',
    })
    agents.broker = createBrokerManager(agents, config, () => () => {}, {
      findSmolvm: async () => null,
      runningMachine,
      monitor,
    })
    const api = broker(agents, { key, registration, roots, owner: root, binary: '', ownerNotebookDir: config.DIR_BASE })
    const guest = brokerOwnerNotebook(ownerNotebookRoots(join(root, 'guest')), (input) => api.request(input))
    const app = createTestHttpApp([join(config.DIR_BASE, 'time')], { agents, userDataDir: join(root, 'data') })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
      page.setDefaultTimeout(6500)
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/settings/resources')
      const section = page.getByRole('region', { name: 'Owner Notebook' })
      const about = section.getByLabel('Share About Me')
      const soul = section.getByLabel('Share Soul')
      await soul.waitFor({ state: 'attached' })
      const initial = [await about.isChecked(), await soul.isChecked(), await page.title()]
      await maybeScreenshot(page, 'owner-notebook.png')
      const toggle = async (key: 'about' | 'soul') => {
        const saved = page.waitForResponse(
          (response) => response.url().endsWith('/agents/_api/atlas/broker') && response.request().method() === 'POST',
        )
        await section
          .locator('label[for="share-owner-' + key + '"]')
          .first()
          .click()
        if (!(await saved).ok()) throw new Error('Sharing change was refused')
      }
      await toggle('soul')
      const result = await readOwnerDocuments(guest)
      await page.reload()
      await soul.waitFor({ state: 'attached' })
      const reopened = [await about.isChecked(), await soul.isChecked()]
      await page.getByRole('link', { name: /All Settings/ }).click()
      const settings = 'sky · Settings · Atlas · Agents'
      await page.waitForFunction((title) => document.title === title, settings)
      await page.goBack()
      await soul.waitFor({ state: 'attached' })
      await page.waitForFunction((title) => document.title === title, initial[2])
      await page.goForward()
      await page.waitForFunction((title) => document.title === title, settings)
      await page.goBack()
      await soul.waitFor({ state: 'attached' })
      await page.setViewportSize({ width: 390, height: 844 })
      await toggle('about')
      const off = await readOwnerDocuments(guest)
      await maybeScreenshot(page, 'owner-notebook-phone.png')
      assert({
        given: 'an owner setting changed from the Resources page on desktop and mobile',
        should: 'persist only the selected changes and update the next read of the same guest',
        actual: [
          initial,
          result.name,
          result.soul.status,
          reopened,
          off.name,
          off.about.status,
          off.soul.status,
          await page.title(),
          await section.evaluate((element) => element.scrollWidth <= element.clientWidth),
        ],
        expected: [
          [true, true, 'sky · Resources · Atlas · Agents'],
          'Jane Doe',
          'revoked',
          [true, false],
          null,
          'revoked',
          'revoked',
          'sky · Resources · Atlas · Agents',
          true,
        ],
      })
    } finally {
      await browser?.close()
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  },
)
