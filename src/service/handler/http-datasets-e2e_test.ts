import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { serve } from '@hono/node-server'
import { broker } from '#lib/agents/broker/dispatch.ts'
import { createBrokerManager } from '#lib/agents/broker/manager.ts'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import { pressRelations } from '#lib/agents/types.ts'
import { DatasetStore } from '#lib/datasets/mod.ts'
import { trackingFixture } from '#lib/tracking/testHelpers.ts'
import { createRenderViewTool } from '#lib/views/chatTool.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test('Datasets serves only the owner and checks agent registrations and origins', async () => {
  const f = await trackingFixture()
  try {
    const ref = { key: 'atlas', registration: 'current' }
    let guest = false
    const agents = {
      identity: () => (guest ? { name: 'Atlas' } : null),
      list: async () => ({ agents: [{ ...ref, name: 'Atlas' }] }),
      withAgent: async (_: string, run: (record: typeof ref) => unknown) => run(ref),
    } as unknown as AgentsHost
    const app = createTestHttpApp([join(f.root, 'time')], { agents })
    const post = (url: string, body: unknown, origin = 'http://localhost') =>
      app.request('/datasets/_api/' + url, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const catalog = (await (await app.request('/datasets/_api')).json()) as { version: string }
    const edit = { op: 'creation', enabled: true, version: catalog.version, agent: ref }
    const denied = await post('access', { ...edit, agent: { ...ref, registration: 'retired' } })
    const cross = await post('access', edit, 'https://example.com')
    const allowed = await post('access', edit)
    const unknown = await app.request('/datasets/_api/no-such-route')
    guest = true
    const blocked = await app.request('/datasets/_api')
    assert({
      given: 'a replaced registration, a cross-site mutation, the owner and a guest',
      should: 'accept only the owner and return JSON for unknown APIs',
      actual: [
        denied.status,
        cross.status,
        allowed.status,
        unknown.status,
        unknown.headers.get('content-type')?.includes('json'),
        blocked.status,
      ],
      expected: [409, 403, 200, 404, true, 403],
    })
  } finally {
    await f.dispose()
  }
})

test(
  {
    name: 'Keep as App preserves live queries from a Chat view through open and refresh',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Atlas\n',
        tempPrefix: 'sky-chat-datasets-',
        chat: (base) => replyThreadTestHost(base),
      },
      async ({ page, origin, userDataDir, errors }) => {
        page.setDefaultTimeout(9000)
        const store = new DatasetStore({ DIR_BASE: join(userDataDir, '..'), DIR_USER_DATA: userDataDir })
        const a = await store.importCsv({ name: 'Alder', csv: 'km\n4\n', operationId: 'alder' })
        const b = await store.importCsv({ name: 'Birch', csv: 'km\n2\n', operationId: 'birch' })
        const add = async (id: string) =>
          store.execute({
            op: 'append',
            id,
            operationId: 'add-' + id,
            revision: (await store.read({ op: 'describe', id })).revision,
            values: { km: 3 },
          })
        const output = await createRenderViewTool(undefined, (q) => store.read(q), true).execute!(
          {
            title: 'Atlas Routes',
            code: 'export default function View({data}) {return <p>{data.label} {data.datasets.trips.matched} / {data.datasets.distance.rows[0].value}</p>}',
            data: '{"label":"Routes"}',
            datasets: {
              trips: { op: 'query', id: a.id },
              distance: { op: 'aggregate', id: b.id, fn: 'sum', column: 'km' },
            },
          },
          { toolCallId: 'routes', messages: [], context: {} },
        )
        await page.route('**/chat/atlas-routes', (route) =>
          route.fulfill({
            json: {
              busy: false,
              turns: [
                { role: 'user', content: 'Compare routes' },
                { role: 'assistant', content: 'Here are both routes.' },
              ],
              runs: [
                {
                  at: 1,
                  tool: 'render_view',
                  callId: 'routes',
                  input: {},
                  output,
                  lines: [],
                  status: 'success',
                  started: 0,
                },
              ],
            },
          }),
        )
        await page.goto(origin + '/thread/atlas-routes')
        const card = page.locator('.sky-inline-view')
        await card.frameLocator('iframe').getByText('Routes 1 / 2').waitFor()
        await card.getByRole('button', { name: 'Keep as App' }).click()
        await card.getByRole('link', { name: /Open App/ }).waitFor()
        await add(a.id)
        await card.getByRole('link', { name: /Open App/ }).click()
        const detail = page.locator('.sky-app-detail')
        const frame = detail.frameLocator('iframe')
        await frame.getByText('Routes 2 / 2').waitFor()
        await add(b.id)
        await detail.getByRole('button', { name: 'Refresh' }).click()
        await frame.getByText('Routes 2 / 5').waitFor()
        const summary = await (await page.request.get(origin + '/apps/_api/kept/atlas-routes')).json()
        assert({
          given: 'the first dataset changes before open and the second before refresh',
          should: 'show both updates and keep queries out of the App summary',
          actual: [
            await frame.locator('p').textContent(),
            'datasets' in summary.app,
            (await page.title()).includes('Atlas Routes'),
            errors,
          ],
          expected: ['Routes 2 / 5', false, true, []],
        })
      },
    )
  },
)

test(
  {
    name: 'Dataset creation, records, undo, navigation and phone layout',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await trackingFixture()
    const ref = { key: 'orbit', registration: 'current' }
    const agents = {
      identity: () => null,
      list: async () => ({ agents: [{ ...ref, name: 'Orbit' }] }),
      withAgent: async (_: string, run: (record: typeof ref) => unknown) => run(ref),
    } as unknown as AgentsHost
    const app = createTestHttpApp([join(f.root, 'time')], { agents })
    await f.put('data/survey.csv', 'date,score\n1901-01-01,2\n')
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing server address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const link = (name: string) => page.getByRole('link', { name, exact: true })
      const title = async (name: string) => page.waitForFunction((value) => document.title === value, name)
      await page.goto('http://127.0.0.1:' + address.port + '/datasets')
      await title('sky · Datasets')
      await page.getByText('Start with your first dataset').waitFor()
      assert({
        given: 'an empty notebook without a started day',
        should: 'open without a Tracking error',
        actual: await page.locator('.sky-ds [role=alert]').count(),
        expected: 0,
      })
      await link('New dataset').click()
      await title('sky · New Dataset · Datasets')
      await page.getByLabel('Dataset name').fill('Atlas')
      await page.getByLabel('Column name').last().fill('score')
      await button('Create dataset').click()
      await title('sky · Atlas · Datasets')
      await button('Add row').click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('date').fill('2030-01-01')
      await dialog.getByLabel('score').fill('8')
      await button('Save row').click()
      await page.getByRole('cell', { name: '8', exact: true }).waitFor()
      const screenshots = env.get('SKY_DATASET_SCREENSHOTS')
      if (screenshots) await page.screenshot({ path: join(screenshots, 'records.png') })
      await link('Access').click()
      await title('sky · Access · Atlas · Datasets')
      await page.getByRole('checkbox', { name: 'Orbit' }).click()
      await page.getByLabel('Edit rows').selectOption('review')
      await page.locator('select:enabled:has(option[value="review"]:checked)').waitFor()
      await page.reload()
      await title('sky · Access · Atlas · Datasets')
      assert({
        given: 'selective access saved from the Access tab',
        should: 'persist independent modes after reload',
        actual: await Promise.all(
          ['Add rows', 'Edit rows', 'Delete rows', 'Add columns'].map((label) => page.getByLabel(label).inputValue()),
        ),
        expected: ['off', 'review', 'off', 'off'],
      })
      await link('History').click()
      await title('sky · History · Atlas · Datasets')
      await page.goBack()
      await title('sky · Access · Atlas · Datasets')
      await page.goForward()
      await title('sky · History · Atlas · Datasets')
      page.once('dialog', (d) => void d.accept())
      await button('Undo').click()
      await page.getByText('Change undone.').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await link('Records').click()
      await page.getByText('No records yet.', { exact: false }).waitFor()
      await title('sky · Atlas · Datasets')
      if (screenshots) await page.screenshot({ path: join(screenshots, 'phone.png') })
      await page.locator('.sky-ds-back').click()
      await link('New dataset').click()
      await page.getByLabel('Dataset name').fill('Survey')
      await page.getByLabel('Source', { exact: true }).selectOption('link')
      await page.locator('datalist option[value="survey.csv"]').waitFor({ state: 'attached' })
      await page.getByLabel('Path inside data/').fill('survey.csv')
      await button('Connect CSV').click()
      await title('sky · Survey · Datasets')
      await page.getByRole('cell', { name: '1901-01-01', exact: true }).waitFor()
      assert({
        given: 'an entire dataset workflow',
        should: 'stay inside the phone viewport without script errors',
        actual: [await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), errors],
        expected: [true, []],
      })
    } finally {
      await browser?.close()
      server.close()
      await f.dispose()
    }
  },
)

test(
  {
    name: 'Resources grants a dataset edit and Needs You applies it once in the approval worker',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1' || process.platform !== 'darwin',
    timeout: 40000,
  },
  async () => {
    const f = await trackingFixture()
    const root = await realpath(f.root)
    const key = 'atlas',
      owner = join(root, 'runtime')
    const roots = {
      DIR_SKY_LOCAL: join(owner, 'agents', key),
      DIR_BASE: join(root, 'notes', 'agents', key),
      DIR_USER_DATA: join(root, 'data', 'agents', key),
    }
    const datasetRoots = { DIR_BASE: join(root, 'notes'), DIR_USER_DATA: join(root, 'data') }
    const config = { ...datasetRoots, DIR_SKY_LOCAL: owner, agentRoots: () => roots }
    const record = { ...pressRelations, name: 'Atlas', key, port: 14000, timezone: 'UTC' }
    await f.put('runtime/agents/atlas/agent.json', JSON.stringify(record))
    const host = createAgentsHost(config)
    const registration = await host.withAgent(key, async (a) => a.registration)
    const agents: AgentsHost = {
      ...host,
      broker: createBrokerManager(host, config, () => () => {}),
      assignmentPort: async () => {
        throw new Error('No VM in test')
      },
      list: async () => ({
        agents: [{ ...record, registration, status: 'running', message: 'Ready' }],
        available: true,
        timezone: 'UTC',
      }),
    }
    const app = createTestHttpApp([join(datasetRoots.DIR_BASE, 'time')], {
      agents,
      userDataDir: datasetRoots.DIR_USER_DATA,
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const store = new DatasetStore(datasetRoots)
      const { id } = await store.importCsv({ name: 'Survey', csv: 'score\n3\n', operationId: 'survey' })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing server address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage()
      page.setDefaultTimeout(9000)
      const origin = 'http://127.0.0.1:' + address.port
      await page.goto(origin + '/agents/atlas/settings/resources')
      const resources = page.getByRole('region', { name: 'Datasets', exact: true })
      await resources.getByRole('checkbox', { name: 'Survey' }).click()
      await resources.getByLabel('Edit rows').selectOption('review')
      await resources.locator('select:enabled:has(option[value="review"]:checked)').waitFor()
      const read = () => store.read({ op: 'query', id })
      const api = broker(host, { key, registration, owner, roots, datasetRoots, binary: '' })
      const request = {
        op: 'update',
        id,
        key: '1',
        revision: (await read()).revision,
        values: { score: 7 },
        operationId: 'correction',
      }
      const proposal = await api.request({ op: 'dataset', request })
      if (!proposal.reference) throw new Error(proposal.message)
      await page.goto(origin + '/needs-you')
      await page.locator('.sky-ny-row').filter({ hasText: 'Survey' }).getByRole('button', { name: 'Review' }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText(/"score": 3/).waitFor()
      await dialog.getByText(/"score": 7/).waitFor()
      const before = await read()
      await dialog.getByRole('button', { name: 'Approve once' }).click()
      await dialog.waitFor({ state: 'hidden' })
      const after = await read()
      const duplicate = await api.review(proposal.reference, true)
      assert({
        given: 'the same change in the owner UI and an independent broker process',
        should: 'show both values and execute exactly once after approval',
        actual: [before.rows[0].values.score, after.rows[0].values.score, after.history?.[0].actor, duplicate.ok],
        expected: [3, 7, key, false],
      })
      await page.goto(origin + '/agents/atlas/activity')
      await page.getByText('Edited a dataset row', { exact: true }).first().waitFor()
      const query = { op: 'query', id } as const
      const visible = await agents.broker!.datasetView(key, registration, query)
      await page.goto(origin + '/agents/atlas/settings/resources')
      await resources.getByRole('checkbox', { name: 'Survey' }).click()
      await resources.getByLabel('Edit rows').waitFor({ state: 'detached' })
      const revoked = await agents.broker!.datasetView(key, registration, query)
      assert({
        given: 'an App maintained by this registration',
        should: 'refresh under the same permissions and lose access when sharing stops',
        actual: [visible && 'rows' in visible ? visible.rows[0].values.score : null, revoked],
        expected: [7, undefined],
      })
    } finally {
      await browser?.close()
      server.close()
      await f.dispose()
    }
  },
)
