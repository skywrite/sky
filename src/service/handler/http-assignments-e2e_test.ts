import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { MockLanguageModelV4 } from 'ai/test'
import sharp from 'sharp'
import { AgentChat, AssignmentReport } from '#lib/agents/assignments.ts'
import { scanInitiative } from '#lib/agents/autonomy.ts'
import type { ActivityPage } from '#lib/agents/broker/activity.ts'
import { createBrokerManager } from '#lib/agents/broker/manager.ts'
import { readChatStream, chatStreamType, type ChatProgress } from '#lib/agents/chatStream.ts'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import * as assets from '#lib/agents/image.ts'
import * as software from '#lib/agents/software/activity.ts'
import * as terminal from '#lib/agents/terminal/mod.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { draftActivity } from '#lib/agents/work/assignment.ts'
import { updateAssignmentTodos } from '#lib/agents/work/assignmentProgress.ts'
import { runAssignment, type RunAssignmentOptions } from '#lib/agents/work/runner.ts'
import { AssignmentSettings } from '#lib/agents/work/schema.ts'
import { AssignmentStore } from '#lib/agents/work/store.ts'
import type { AssignmentRun } from '#lib/agents/work/types.ts'
import { runAgentAssignments } from '#lib/agents/worker.ts'
import { defaultWorkPolicy } from '#lib/agents/workPolicy.ts'
import { hash } from '#lib/outbox/files.ts'
import { planWorkstreamDay } from '#lib/workstreams/day.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import * as models from '#shared/ai/models.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { chatStep } from '#test/agentChatModel.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { maintenanceRequest } from './agents/bridge.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot, PNG_1X1_BASE64 } from './httpWysiwygE2eTestHelpers.ts'
import type { AgentRequestHistory } from './needsYou/types.ts'

const today = '2026-01-12'
const now = today + ' 09:00'
const name = 'Atlas'
function scanAssignments(options: Omit<RunAssignmentOptions, 'id' | 'trigger'>) {
  return runAgentAssignments({
    ...options,
    agentWorkload: () => ({
      name,
      role: pressRelations.role,
      timeDir: path.join(options.store.notebookRoot, 'time'),
      preset: 'test',
      model: () => {
        throw new Error('No ranking required')
      },
      enabled: async () => true,
    }),
  })
}
const brief = 'Draft the announcement for the new library. Include its opening date.'
const question = 'Which date has been confirmed?'
const answer = 'The library opens on 2026-02-01.'
const endpoint = '/agents/_api/atlas/assignments'
const chat = '/agents/_api/atlas/chat'
const message = (text: string, item?: { id: string; revision: string }) => ({
  requestId: randomUUID(),
  text,
  replyTo: item && { id: item.id, revision: item.revision },
})
const advice = 'I would lead with the opening date.'
const conversation = [
  { intent: 'reply', reply: advice, title: '', due: '', sources: [] },
  {
    intent: 'assign',
    reply: 'I’ll prepare the announcement for review.',
    title: 'Library opening',
    due: '2026-01-20',
    sources: [],
  },
  { intent: 'revise', reply: 'I’ll use the confirmed date.', title: '', due: '', sources: [] },
]
const handoff = () => ({
  action: 'assign',
  requestId: randomUUID(),
  title: 'Library opening',
  brief,
  due: '2026-01-20',
})

async function fixture(activity = false, maintenance?: Pick<AgentsHost, 'maintenance' | 'reviewUpdate'>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-assignment-'))
  const timeDir = path.join(root, 'time')
  const profile = path.join(root, 'me/about.md')
  await mkdir(path.dirname(profile))
  await writeFile(profile, 'Prepare sourced announcements and flag missing facts.')
  await writeFile(path.join(root, 'config.jsonc'), JSON.stringify({ agent: { name, role: pressRelations.role } }))
  const agents = createAgentsHost({
    DIR_SKY_LOCAL: root,
    agentRoots: () => {
      throw new Error('Unexpected nested delegation')
    },
  })
  const store = new AssignmentStore(
    path.join(root, 'content/workstreams'),
    path.join(root, 'state'),
    root,
    () => today,
    path.join(root, 'content'),
  )
  const runs: Promise<AssignmentRun>[] = []
  const calls: Record<string, unknown>[] = []
  const execution: Pick<RunAssignmentOptions, 'draft' | 'verifyAction'> = {
    draft: async (context) => {
      calls.push(context)
      return context.feedback
        ? { summary: 'Draft prepared', draft: answer, question: '' }
        : { summary: 'Need one fact.', draft: '', question }
    },
    verifyAction: async () => ({
      satisfied: true,
      rationale: 'The draft uses the supplied date.',
      artifactEvidence: [answer],
      sourceEvidence: [],
      missingInputs: [],
      requiresExternalResult: false,
    }),
  }
  const switches = { paused: false, heartbeatPaused: false }
  const heartbeat: NonNullable<AgentsHost['heartbeat']> = async () => ({
    name: 'heartbeat',
    status: switches.heartbeatPaused ? 'paused' : 'active',
    brief: 'Look for work within the role.',
    revision: 'a'.repeat(64),
  })
  const guest = createTestHttpApp([timeDir], {
    agents: { ...agents, heartbeat, ...maintenance },
    workstreams: {
      store: new WorkstreamStore(store.dir, store.stateDir, store.notebookRoot, store.today, store.contentRoot),
      now: () => now,
      today: () => today,
      draft: async () => {
        throw new Error('Do not use the general capture prompt')
      },
      planDay: async () => {
        throw new Error('Do not plan assignments through Projects')
      },
    },
    assignments: {
      store,
      now: () => now,
      identityTime: () => now,
      assignmentsActive: async () => !switches.paused,
      wakeAssignments: (id) => {
        if (!id) return Promise.resolve()
        const run = runAssignment({ store, id, trigger: 'context', now, ...execution })
        runs.push(run)
        return run
      },
      planDay: (id, activityId, day, revision) =>
        planWorkstreamDay({ store, timeDir, now: () => now }, id, activityId, day, revision),
    },
  })
  const server = serve({ fetch: guest.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No guest address')
  const agent: AgentSummary = {
    ...pressRelations,
    registration: 'sample',
    name,
    key: 'atlas',
    port: address.port,
    status: 'running',
    message: 'Ready',
    timezone: 'UTC',
  }
  const host: AgentsHost = {
    ...createAgentsHost({
      DIR_SKY_LOCAL: path.join(root, 'owner'),
      agentRoots: () => ({ DIR_SKY_LOCAL: root, DIR_BASE: root, DIR_USER_DATA: path.join(root, 'data') }),
    }),
    list: async () => ({ agents: [agent], available: true, timezone: 'UTC' }),
    assignmentPort: async (key) => {
      if (key !== agent.key) throw new Error('Invalid key')
      return agent.port
    },
  }
  host.withAgent = async (_, run) => run(agent)
  if (activity) {
    const manager = createBrokerManager(
      host,
      {
        DIR_SKY_LOCAL: path.join(root, 'owner'),
        agentRoots: () => ({
          DIR_SKY_LOCAL: path.join(root, 'owner', 'agents', 'atlas'),
          DIR_BASE: root,
          DIR_USER_DATA: path.join(root, 'data'),
        }),
      },
      () => () => {},
    )
    host.broker = { ...manager, prepare: () => undefined }
  }
  const owner = createTestHttpApp([path.join(root, 'owner/time')], { agents: host })
  const send = (input: unknown, origin = 'http://localhost', route = endpoint) =>
    owner.request('http://localhost' + route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  const get = async (id: string) => {
    await Promise.all(runs)
    const res = await owner.request('http://localhost' + endpoint + '?id=' + encodeURIComponent(id))
    return AssignmentReport.parse(await res.json()).selected!
  }
  const close = async () => {
    await Promise.allSettled(runs)
    if ('closeAllConnections' in server) server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
  const say = (input: unknown) => send(input, 'http://localhost', chat)
  const history = async (query = '') =>
    AgentChat.parse(await (await owner.request('http://localhost' + chat + query)).json())
  return {
    guest,
    guestURL: 'http://127.0.0.1:' + address.port,
    owner,
    host,
    root,
    store,
    send,
    say,
    history,
    get,
    close,
    calls,
    runs,
    execution,
    timeDir,
    profile,
    switches,
    heartbeat,
    agent,
  }
}

const photoReport = [
  '| Product | Folder | Photo | Seller | Price | Match | Concerns | Recommendation |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| Atlas lamp | `Samples` | `desk/green.png` | Example Studio | $45 | Model confirmed | Bulb sold separately | Check the cord length. |',
  '| Oak stand | `Samples` | `desk/stand.jpg` | Example Inc | Unknown | Likely | Dimensions missing | Ask for measurements. |',
  '',
  '![Tracking](https://example.org/beacon) <img src="/beacon">',
].join('\n')

test('Projects cannot list, run, pause or reconfigure agent assignments', async () => {
  const { send, guest, get, store, close } = await fixture()
  try {
    const { id } = AssignmentReport.parse(await (await send(handoff())).json()).selected!
    await get(id)
    const work = (await store.get(id))!
    const grant = await store.getGrant(id)
    const base = '/workstreams/_api/'
    const bookmark = await guest.request('/projects/' + id + '?activity=draft')
    const list = (await (await guest.request(base + 'status')).json()) as { items: { id: string }[] }
    const status = async (suffix: string, body: unknown) =>
      (
        await guest.request(base + id + suffix, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status
    assert({
      given: 'a valid assignment ID and current revision',
      should: 'keep the task and its controls in Work even on a direct project URL',
      actual: [
        bookmark.headers.get('location'),
        list.items.some((entry) => entry.id === id),
        (await guest.request(base + id)).status,
        await status('/run', {}),
        await status('/status', { revision: work.revision, state: 'paused' }),
        await status('/sky', { revision: work.revision, settings: { mode: 'off' } }),
        (await store.get(id))?.revision === work.revision,
        (await store.getGrant(id)).revision === grant.revision,
      ],
      expected: ['/agents/_self/work/' + id, false, 404, 404, 404, 404, true, true],
    })
  } finally {
    await close()
  }
})

test(
  {
    name: 'The agent notebook opens Work directly and keeps its own status and title on navigation',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { send, guestURL, get, close } = await fixture()
    let browser
    try {
      const { id } = AssignmentReport.parse(await (await send(handoff())).json()).selected!
      const detail = await get(id)
      browser = await launchSharedBrowser()
      const page = await browser.newPage()
      page.setDefaultTimeout(8000)
      await page.goto(guestURL + '/agents/_self/work/' + id)
      const work = page.getByRole('region', { name: 'Work with Atlas' })
      const title = work.getByRole('heading', { name: detail.title })
      await title.waitFor()
      const direct = await page.title()
      const controls = await work.getByRole('button', { name: /Pause work|Cancel assignment|Submit answer/ }).count()
      await work.getByRole('link', { name: /All work/ }).click()
      const row = work.getByRole('link', { name: new RegExp(detail.title) })
      await row.waitFor()
      const list = await page.title()
      await row.click()
      await title.waitFor()
      await page.goBack()
      await row.waitFor()
      await page.goForward()
      await title.waitFor()
      assert({
        given: 'a direct assignment link and navigation through the guest notebook',
        should: 'show current results with no owner controls and restore the assignment title',
        actual: [direct.includes(detail.title), controls, list.includes('Work'), await page.title()],
        expected: [true, 0, true, direct],
      })
    } finally {
      await browser?.close()
      await close()
    }
  },
)

test('Only the owner can fetch a photo by revision and product row', async () => {
  const { owner, guest, host, send, get, close, execution } = await fixture()
  try {
    execution.draft = async () => ({ summary: 'First look', draft: photoReport, question: 'Which products?' })
    const accepted = AssignmentReport.parse(await (await send(handoff())).json()).selected!
    const { id, revision } = await get(accepted.id)
    const path =
      'http://localhost' + endpoint + '/photo?id=' + encodeURIComponent(id) + '&revision=' + revision + '&index='
    const files: string[] = []
    host.workspace!.reportPhoto = async (_, folder, name) => {
      files.push(folder + '/' + name)
      return Buffer.from([255, 216, 255, 217])
    }
    const photo = await owner.request(path + '0')
    assert({
      given: 'one valid row, a stale revision, an extra path parameter, an unknown index and a guest request',
      should: 'resolve exactly one file and keep the owner preview private',
      actual: [
        photo.status,
        photo.headers.get('content-type'),
        photo.headers.get('cache-control'),
        (await owner.request(path.replace(revision, 'f'.repeat(64)) + '0')).status,
        (await owner.request(path + '0&path=extra.png')).status,
        (await owner.request(path + '2')).status,
        (await guest.request(path + '0')).status,
        files,
      ],
      expected: [200, 'image/jpeg', 'private, no-store', 404, 404, 404, 403, ['Samples/desk/green.png']],
    })
  } finally {
    await close()
  }
})

test(
  {
    name: 'Work shows one product photo at a time and sends on the final choice for the displayed revision',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, host, execution, send, get, close } = await fixture()
    const jpeg = await sharp({ create: { width: 190, height: 400, channels: 3, background: '#dceadd' } })
      .jpeg()
      .toBuffer()
    const photos: string[] = []
    host.workspace!.reportPhoto = async (key, folder, file) => {
      photos.push([key, folder, file].join('/'))
      return file === 'desk/green.png' ? jpeg : undefined
    }
    execution.draft = async (context) =>
      context.feedback
        ? { summary: 'Updated.', draft: answer, question: '' }
        : { summary: 'Two results.', draft: photoReport, question: 'Which items should I research?' }
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const accepted = AssignmentReport.parse(
        await (await send({ ...handoff(), title: 'Desk supplies' })).json(),
      ).selected!
      const { id, revision } = await get(accepted.id)
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1220, height: 850 } })
      page.setDefaultTimeout(8000)
      const posts: unknown[] = []
      const loads: string[] = []
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith(endpoint)) posts.push(request.postDataJSON())
        if (/example\.org|\/beacon|desk\//.test(request.url())) loads.push(request.url())
      })
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/work/' + encodeURIComponent(id))
      const card = page.getByRole('region', { name: 'Product Review' })
      const button = (name: string) => card.getByRole('button', { name, exact: true })
      await card.getByRole('heading', { name: 'Atlas lamp' }).waitFor()
      await card.getByRole('img').evaluate((image: HTMLImageElement) => image.decode())
      await maybeScreenshot(page, 'agent-product.png')
      assert({
        given: 'the direct link to a product report',
        should: 'open only its first linked photo with no background submission or guest URL loads',
        actual: [await page.title(), await card.getByRole('heading').count(), photos, posts, loads],
        expected: ['sky · Atlas lamp · Desk supplies · Atlas · Agents', 1, ['atlas/Samples/desk/green.png'], [], []],
      })
      await button('Enlarge photo of Atlas lamp').click()
      await page.getByRole('dialog').getByRole('img', { name: 'Atlas lamp' }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await button('Next').click()
      await card.getByText(/Couldn’t open/).waitFor()
      await button('Previous').click()
      await page.setViewportSize({ width: 390, height: 844 })
      await card.getByRole('img').evaluate((image: HTMLImageElement) => image.decode())
      await maybeScreenshot(page, 'agent-product-phone.png')
      const fits = await card.evaluate((el) => el.scrollWidth <= el.clientWidth)
      await button('Research further').click()
      await card.getByRole('heading', { name: 'Oak stand' }).waitFor()
      await page.goto('http://127.0.0.1:' + address.port + '/needs-you/' + encodeURIComponent('assignment:atlas:' + id))
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('link', { name: 'Review in Work' }).click()
      await card.getByRole('heading', { name: 'Oak stand' }).waitFor()
      await page.getByRole('link', { name: '‹ All work' }).click()
      await page.getByRole('link', { name: /Desk supplies/ }).waitFor()
      await page.goBack()
      await card.getByRole('heading', { name: 'Oak stand' }).waitFor()
      await page.goForward()
      await page.getByRole('link', { name: /Desk supplies/ }).waitFor()
      await page.goBack()
      await card.getByRole('heading', { name: 'Oak stand' }).waitFor()
      await button('Finish early').waitFor()
      await button('Previous').click()
      await button('Undo').click()
      await button('Research further').click()
      await card.getByText(/Couldn’t open/).waitFor()
      assert({
        given: 'a phone, history navigation, a missing photo and a corrected first choice',
        should: 'fit the screen and preserve the first choice while showing the second product',
        actual: [fits, await page.title(), posts.length, loads],
        expected: [true, 'sky · Oak stand · Desk supplies · Atlas · Agents', 0, []],
      })
      await page.route('**' + endpoint, (route) => route.abort(), { times: 1 })
      await button('Pass').click()
      await card.getByText('Delivery unconfirmed.').waitFor()
      await button('Try again').last().click()
      await page.getByRole('button', { name: 'Approve draft' }).waitFor()
      assert({
        given: 'a tap on the last undecided product and a connection failure',
        should: 'retry the exact answer for the same revision without a confirmation screen or an approval',
        actual: [posts.length, JSON.stringify(posts[0]) === JSON.stringify(posts[1]), posts[1]],
        expected: [
          2,
          true,
          {
            action: 'revise',
            id,
            revision,
            feedback:
              'My choices for the product table in your last report, counting data rows from 1.\nResearch further — rows 1.\nPass — rows 2.\nAsk me before any purchase.',
          },
        ],
      })
      execution.draft = async (context) => ({
        summary: 'Desk options',
        draft: photoReport,
        question: context.feedback ? 'How wide is the desk?' : 'Which products should I research further?',
      })
      const next = AssignmentReport.parse(await (await send({ ...handoff(), title: 'Desk options' })).json()).selected!
      const second = await get(next.id)
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/work/' + encodeURIComponent(next.id))
      await button('Pass').click()
      await button('Finish early').click()
      await page.getByText('How wide is the desk?', { exact: true }).waitFor()
      await page.getByLabel('Your answer').waitFor()
      await maybeScreenshot(page, 'agent-product-question.png')
      assert({
        given: 'an early finish followed by a different question about the same items',
        should: 'leave undecided rows alone and show the photos without asking for the same choices again',
        actual: [posts.length, posts[2], await button('Pass').count(), await card.getByRole('heading').innerText()],
        expected: [
          3,
          {
            action: 'revise',
            id: next.id,
            revision: second.revision,
            feedback:
              'My choices for the product table in your last report, counting data rows from 1.\nPass — rows 1.\nLeave the other products undecided.\nAsk me before any purchase.',
          },
          0,
          'Atlas lamp',
        ],
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test(
  {
    name: 'Work shows optional product feedback during a batch and can leave a lookup open on an older report',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, guest, host, execution, send, get, close, store } = await fixture()
    const jpeg = await sharp({ create: { width: 260, height: 430, channels: 3, background: '#e8eef5' } })
      .jpeg()
      .toBuffer()
    host.workspace!.reportPhoto = async () => jpeg
    const access = 'Could I have permission to open websites to confirm the lamp price?'
    const summary = 'Two items checked. I’m continuing with the rest of the catalog.'
    const notes = 'Check the chair next.'
    const inputs: Record<string, unknown>[] = []
    execution.draft = async (context) => {
      inputs.push(context)
      if (inputs.length === 1)
        return {
          summary,
          question: 'Which products should I research further?',
          draft: photoReport,
          progress: { notes },
        }
      if (inputs.length === 2) return { summary: 'Lookup paused.', draft: photoReport, question: access }
      return { summary: 'Continuing with the catalog.', draft: '', question: '', progress: { notes } }
    }
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const initial = AssignmentReport.parse(
        await (await send({ ...handoff(), title: 'Research the catalog' })).json(),
      ).selected!
      const { id } = initial
      const sample = await get(id)
      const old = AssignmentReport.parse(
        await (
          await guest.request('http://localhost/agents/_api/_self/assignments?progress=1&id=' + encodeURIComponent(id))
        ).json(),
      )
      const photo = (revision: string) =>
        owner.request(
          'http://localhost' + endpoint + '/photo?id=' + encodeURIComponent(id) + '&index=0&revision=' + revision,
        )
      assert({
        given: 'a partial report before any draft exists',
        should: 'keep the raw table off older owners, bind photos to the feedback version and allow immediate progress',
        actual: [
          sample.status,
          sample.resumeAt,
          sample.draft,
          sample.preview?.report,
          old.selected?.preview?.report,
          (await photo(sample.revision)).status,
          (await photo(sample.steeringRevision!)).status,
        ],
        expected: ['queued', undefined, '', photoReport, undefined, 404, 200],
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1240, height: 920 } })
      page.setDefaultTimeout(8000)
      const sent: { revision?: string; index?: number; choice?: string; action?: string }[] = []
      page.on('request', (request) => {
        if (request.method() === 'POST' && [chat, endpoint].some((path) => request.url().endsWith(path)))
          sent.push(request.postDataJSON())
      })
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/work/' + encodeURIComponent(id))
      const card = page.getByRole('region', { name: 'Product Review' })
      await card.getByRole('img').evaluate((image: HTMLImageElement) => image.decode())
      await card.getByText(/Optional feedback/).waitFor()
      await maybeScreenshot(page, 'agent-product-progress.png')
      await card.getByRole('button', { name: 'Research further' }).click()
      await card.getByRole('button', { name: 'Pass', exact: true }).click()
      await card.getByText('Atlas asked for web access.').waitFor()
      const latest = await get(id)
      assert({
        given: 'the last choice on a live sample and a follow-up about web access',
        should: 'save each row immediately against its original update, retire the invitation, and grant no access',
        actual: [
          sent.map((s) => [s.action, s.index, s.choice, s.revision]),
          (await photo(sample.steeringRevision!)).status,
          (inputs[1].productChoices as { item: string; decision: string }[]).map((c) => [
            JSON.parse(c.item).name,
            c.decision,
          ]),
          inputs[1].progress,
          latest.status,
          await page.getByRole('textbox', { name: 'Your answer' }).count(),
          await page.getByRole('button', { name: 'Approve draft' }).count(),
          await page.getByRole('link', { name: 'Software & Updates' }).getAttribute('href'),
        ],
        expected: [
          [
            ['choose', 0, 'research', sample.steeringRevision],
            ['choose', 1, 'pass', sample.steeringRevision],
          ],
          404,
          [['Atlas lamp', 'research']],
          { summary, notes, resumeAt: now },
          'waiting',
          0,
          0,
          '/agents/atlas/settings/software',
        ],
      })
      await maybeScreenshot(page, 'agent-product-web.png')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: 'Continue other items' }).scrollIntoViewIfNeeded()
      await maybeScreenshot(page, 'agent-product-web-phone.png')
      await page.getByRole('button', { name: 'Continue other items' }).click()
      await page.getByText('Continuing with the catalog.', { exact: true }).waitFor()
      const continued = await get(id)
      assert({
        given: 'the owner deliberately leaves a question open on a paused project',
        should: 'resume only the same project with a scoped revision and preserve prior decisions',
        actual: [
          sent.length,
          sent[2].action,
          continued.status,
          continued.feedback.startsWith(latest.feedback),
          continued.feedback.includes('no new access or purchase approval'),
          (await store.get(id))?.assignment?.approvedDigest,
        ],
        expected: [3, 'revise', 'queued', true, true, undefined],
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test('The maintenance bridge checks identity and revision before sending the owner’s answer', async () => {
  const target = 'a'.repeat(40)
  const id = 'b'.repeat(64)
  const revision = 'c'.repeat(64)
  const route = '/agents/_api/atlas/maintenance/' + id
  const answers: string[] = []
  const { owner, agent, root, send, close } = await fixture(false, {
    maintenance: async (key) => ({
      agent: key,
      protocol: 1,
      items: [{ id, target, state: 'decision', at: 100, component: 'update' }],
    }),
    reviewUpdate: async (key, incident, input) => {
      if (input) answers.push(input.answer)
      return {
        agent: key,
        id: incident,
        target,
        revision,
        summary: 'Check the dependency.',
        evidence: 'Private diagnosis.',
        answered: !!input,
      }
    },
  })
  try {
    const report = await maintenanceRequest(agent.port, agent.key)
    const detail = await owner.request('http://localhost' + route)
    const input = { target, revision, answer: 'Check the existing installation.' }
    const post = (payload: unknown) => send(payload, 'http://localhost', route)
    const invalid = await post({ ...input, enable: true })
    const external = await send(input, 'https://example.com', route)
    const stale = await post({ ...input, revision: 'd'.repeat(64) })
    const accepted = await post(input)
    await writeFile(
      path.join(root, 'config.jsonc'),
      JSON.stringify({ agent: { name: 'Studio', role: pressRelations.role } }),
    )
    const mismatch = await post(input)
    const wrong = await maintenanceRequest(agent.port, agent.key).catch(() => null)
    assert({
      given: 'a private report, an extra grant, stale review, current answer and a replaced guest',
      should: 'keep evidence out of polling and send only the current decision to the checked recipient',
      actual: [
        report?.items[0].state,
        JSON.stringify(report).includes('Private'),
        (await detail.text()).includes('Private diagnosis.'),
        invalid.status,
        external.status,
        stale.status,
        accepted.status,
        mismatch.status,
        wrong,
        answers,
      ],
      expected: ['decision', false, true, 400, 403, 409, 200, 409, null, [input.answer]],
    })
  } finally {
    await close()
  }
})

test('Owner Activity joins a verified assignment response without storing the brief', async () => {
  const { owner, guest, send, close } = await fixture(true)
  const url = 'http://localhost/agents/_api/atlas/activity'
  try {
    const input = handoff()
    const response = AssignmentReport.parse(await (await send(input)).json())
    const page = (await (await owner.request(url + '?turn=' + input.requestId + '&period=all')).json()) as ActivityPage
    const [reply, started] = page.events
    assert({
      given: 'a handoff through the real owner and guest HTTP bridge',
      should: 'record the owner request and reported assignment ID and keep this metadata owner-only',
      actual: [
        page.events.length,
        reply.trace === started.id,
        started.actor,
        reply.evidence,
        reply.workId,
        JSON.stringify(page).includes(brief),
        (await guest.request(url)).status,
        (await owner.request(url + '?event=invalid')).status,
      ],
      expected: [2, true, 'owner', 'reported', response.selected?.id, false, 403, 400],
    })
  } finally {
    await close()
  }
})

test('an owner can hand off a brief once, answer a question, and approve exactly one private draft', async () => {
  const { owner, guest, store, send, get, close, calls, timeDir, profile } = await fixture()
  try {
    await store.create({ title: 'Unrelated project', intent: 'Other private work' }, now)
    const input = handoff()
    const foreign = await send(input, 'https://example.org')
    const override = await send({ ...input, url: 'https://example.org', publish: true })
    const reverse = await guest.request('http://localhost' + endpoint)
    const self = await owner.request('http://localhost/agents/_api/_self/assignments')
    assert({
      given: 'a third-party site, undeclared authority, reverse delegation and a personal recipient',
      should: 'reject each before starting work',
      actual: [foreign.status, override.status, reverse.status, self.status, calls.length],
      expected: [403, 400, 403, 404, 0],
    })
    const submitted = await send(input)
    const receipt = AssignmentReport.parse(await submitted.json())
    const id = receipt.selected!.id
    const pending = await get(id)
    const repeated = AssignmentReport.parse(await (await send(input)).json())
    const changed = await send({ ...input, brief: 'Different brief' })
    const day = await readFile(path.join(timeDir, dayFile(new PlainDate(today))), 'utf8')
    const project = (await store.get(id))!
    assert({
      given: 'one handoff, a repeated transport request and unrelated guest data',
      should: 'scope the model input, link one Today activity, leave Projects unscheduled and wait for missing facts',
      actual: [
        receipt.items.length,
        pending.status,
        pending.summary,
        repeated.selected?.id,
        changed.status,
        calls.length,
        calls[0]?.brief,
        JSON.stringify(calls).includes('Other private work'),
        day.includes('/agents/_self/work/' + id + '?activity=draft'),
        await readFile(path.join(store.stateDir, 'automations/workstreams.md'), 'utf8').then(
          () => true,
          () => false,
        ),
        project.due,
        project.activities[0].executor,
      ],
      expected: [1, 'waiting', question, id, 409, 1, brief, false, true, false, input.due, 'sky'],
    })
    await writeFile(profile, 'A new role for future assignments')
    const reply = await send({ action: 'revise', id, revision: pending.revision, feedback: answer })
    const ready = await get(id)
    const duplicate = await send({ action: 'revise', id, revision: pending.revision, feedback: answer })
    const stale = await send({ action: 'approve', id, revision: pending.revision })
    assert({
      given: 'new facts, an edited role and stale owner actions',
      should: 'finish under the original role and wait quietly for human review',
      actual: [
        reply.status,
        ready.status,
        ready.draft.trim(),
        calls.length,
        calls[1]?.profile === calls[0]?.profile,
        duplicate.status,
        stale.status,
      ],
      expected: [200, 'review', answer, 2, true, 409, 409],
    })
    const approve = { action: 'approve', id, revision: ready.revision }
    const accepted = await send(approve)
    const done = await get(id)
    const historyPath = 'http://localhost/needs-you/_api/agent-history?key=atlas&registration='
    const history: AgentRequestHistory = await (await owner.request(historyPath + 'sample')).json()
    assert({
      given: 'an answer and a guarded approval saved by a guest, plus a stale registration',
      should: 'show the outcomes on demand only to the current owner without exporting the draft or feedback',
      actual: [
        (await owner.request(historyPath + 'previous')).status,
        (await guest.request(historyPath + 'sample')).status,
        receipt.requestHistory,
        history.items.map((r) => [r.title, r.reason, r.href]),
        JSON.stringify(history).includes(answer),
      ],
      expected: [
        404,
        404,
        undefined,
        [
          [input.title, 'You approved the draft.', '/agents/atlas/work/' + id],
          [question, 'You answered this question.', '/agents/atlas/work/' + id],
        ],
        false,
      ],
    })
    const saved = (await store.get(id))!
    const artifact = path.join(store.contentRoot, saved.artifacts[0].path)
    await writeFile(artifact, (await readFile(artifact, 'utf8')) + '\n\nA new claim.')
    const edited = await get(id)
    assert({
      given: 'an approval and a subsequent change in the draft file',
      should: 'record completion, keep publication separate and invalidate approval for the new text',
      actual: [
        accepted.status,
        done.status,
        saved.state,
        saved.activities[0].state,
        saved.reporting.length,
        edited.status,
        (await send(approve)).status,
      ],
      expected: [200, 'approved', 'completed', 'done', 0, 'review', 409],
    })
  } finally {
    await close()
  }
})

test('scheduled assignments honor pauses, recover without a browser, and never reinstate revoked permission', async () => {
  const { store, send, get, close, switches, execution, runs } = await fixture()
  try {
    switches.paused = true
    const input = handoff()
    const accepted = AssignmentReport.parse(await (await send(input)).json()).selected!
    switches.paused = false
    const id = accepted.id
    const recovered = new AssignmentStore(store.dir, store.stateDir, store.notebookRoot, store.today, store.contentRoot)
    const scan = await scanAssignments({ store: recovered, now, ...execution })
    const waiting = await get(id)
    await recovered.configureSky(id, AssignmentSettings.parse({ mode: 'off' }), (await recovered.get(id))!.revision)
    await send(input)
    const grant = await store.getGrant(id)
    assert({
      given: 'a paused system automation, a fresh project store and a lost response after revocation',
      should: 'defer the work, run from disk and preserve the off setting',
      actual: [accepted.status, runs.length, scan.reviewed, waiting.status, grant.mode],
      expected: ['paused', 0, 1, 'waiting', 'off'],
    })
  } finally {
    await close()
  }
})

test(
  {
    name: 'Agents opens in direct chat and keeps the same work and review in sync across navigation',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, close, calls } = await fixture()
    const released = Promise.withResolvers<void>()
    const { select } = simulatedModel(
      { ...conversation[0], pause: released.promise, reply: advice + ' ![image](https://example.org/image.png)' },
      conversation[1],
      conversation[2],
    )
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1390, height: 910 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = 'http://127.0.0.1:' + address.port
      await page.goto(base + '/agents/atlas')
      const main = page.locator('.sky-agents')
      const agentChat = page.getByRole('region', { name: 'Chat with Atlas' })
      const editor = agentChat.getByRole('textbox', { name: 'Message Atlas' })
      const tabs = main.getByRole('navigation', { name: 'Atlas' })
      const ask = async (text: string) => {
        await editor.click()
        await page.keyboard.type(text)
        await page.keyboard.press('Enter')
      }
      await editor.waitFor()
      const initial = await page.title()
      await ask('How would you position a library opening?')
      // The model cannot finish until the browser actually shows its first delta.
      await agentChat.getByText(advice.slice(0, 8).trim(), { exact: true }).waitFor()
      released.resolve()
      await agentChat.getByText(advice, { exact: false }).waitFor()
      assert({
        given: 'an ordinary question in the main composer and a reply with a remote image',
        should: 'stay in the conversation without loading guest content or starting a project',
        actual: [
          initial,
          calls.length,
          await agentChat.locator('img').count(),
          await main.getByText('Assign work').count(),
        ],
        expected: ['sky · Chat · Atlas · Agents', 0, 0, 0],
      })
      await ask(brief)
      await agentChat.getByText(question, { exact: true }).waitFor()
      await tabs.getByRole('link', { name: 'Work' }).click()
      const row = main.getByRole('link', { name: /Library opening/ })
      await row.click()
      const work = page.getByRole('region', { name: 'Work with Atlas' })
      await work.getByText(question, { exact: true }).waitFor()
      const detail = page.url()
      const title = await page.title()
      await page.goBack()
      await row.waitFor()
      const back = await page.title()
      await page.goForward()
      await work.getByText(question, { exact: true }).waitFor()
      await page.reload()
      await work.getByText(question, { exact: true }).waitFor()
      const direct = await page.title()
      await tabs.getByRole('link', { name: 'Settings' }).click()
      await main.getByText('Identity & Brief').waitFor()
      const profile = await page.title()
      await tabs.getByRole('link', { name: 'Chat' }).click()
      await agentChat.getByText(question, { exact: true }).waitFor()
      await agentChat.getByRole('button', { name: 'Reply about this' }).click()
      await ask(answer)
      const approve = agentChat.getByRole('button', { name: 'Approve draft' })
      await approve.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await approve.waitFor()
      const mobile = await main.evaluate((e) => e.scrollWidth <= e.clientWidth)
      const fits = await editor.evaluate((e) => e.getBoundingClientRect().bottom <= window.innerHeight)
      await approve.click()
      await agentChat.getByText('Approved', { exact: true }).waitFor()
      await tabs.getByRole('link', { name: 'Work' }).click()
      await row.getByText('Approved', { exact: true }).waitFor()
      await row.click()
      await work.getByText('Approved Draft', { exact: true }).waitFor()
      assert({
        given: 'a request and answer in chat, plus one review after a narrow direct reload',
        should: 'retain a single project, show the approval in Work, and keep titles and navigation current',
        actual: [
          new URL(detail).pathname.startsWith('/agents/atlas/work/'),
          page.url() === detail,
          title,
          back,
          direct,
          profile,
          await page.title(),
          mobile,
          fits,
          calls.length,
          errors,
        ],
        expected: [
          true,
          true,
          'sky · Library opening · Atlas · Agents',
          'sky · Work · Atlas · Agents',
          'sky · Library opening · Atlas · Agents',
          'sky · Settings · Atlas · Agents',
          'sky · Library opening · Atlas · Agents',
          true,
          true,
          2,
          [],
        ],
      })
    } finally {
      released.resolve()
      select.mockRestore()
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test(
  {
    name: 'an agent chat previews a contract, sends text once and renders a private change for approval',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, close, agent, execution, history, calls } = await fixture()
    agent.role = 'Contract review'
    const { select } = simulatedModel({
      ...conversation[1],
      title: 'Review delivery',
      reply: 'I’ll review the delivery terms.',
    })
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    const sample = { name: 'Sample.md', text: 'Section 3. Delivery in ten days.' }
    let browser
    try {
      const draft = 'Delivery in [-ten days-]{+ten business days+}.'
      execution.verifyAction = async () => ({
        satisfied: true,
        rationale: 'Cites the delivery terms and proposes a deadline.',
        artifactEvidence: [draft],
        sourceEvidence: [{ sourceId: 'attachment', quote: 'Delivery in ten days.' }],
        missingInputs: [],
        requiresExternalResult: false,
      })
      execution.draft = async (context) => {
        calls.push(context)
        return { summary: 'Section 3 needs a clearer deadline.', draft, question: '' }
      }
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
      page.setDefaultTimeout(10000)
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas')
      const region = page.getByRole('region', { name: 'Chat with Atlas' })
      const button = (name: string) => region.getByRole('button', { name, exact: true })
      const picker = page.waitForEvent('filechooser')
      await button('Attach a contract').click()
      await (await picker).setFiles({ name: sample.name, mimeType: 'text/markdown', buffer: Buffer.from(sample.text) })
      const preview = page.getByRole('dialog', { name: sample.name })
      await preview.getByText(sample.text, { exact: true }).waitFor()
      await maybeScreenshot(page, 'agent-document.png')
      await preview.getByRole('button', { name: 'Attach text' }).click()
      await preview.waitFor({ state: 'hidden' })
      const original = await history()
      await button('Send').click()
      const approve = button('Approve draft')
      await approve.waitFor()
      const pending = await history()
      await maybeScreenshot(page, 'agent-redline.png')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await approve.waitFor()
      await maybeScreenshot(page, 'agent-redline-phone.png')
      assert({
        given: 'a preview and a sent request followed by a mobile reload',
        should: 'send no text until confirmed, keep it separate from the brief and show the exact change',
        actual: [
          original.turns.length,
          pending.turns[0].documentName,
          JSON.stringify(pending).includes(sample.text),
          calls.length,
          calls[0].attachedDocument,
          await region.locator('del').textContent(),
          await region.locator('ins').textContent(),
          await region.evaluate((el) => el.scrollWidth <= el.clientWidth),
          pending.selected?.status,
        ],
        expected: [0, sample.name, false, 1, sample, 'ten days', 'ten business days', true, 'review'],
      })
      await approve.click()
      await region.getByText('Approved Draft', { exact: true }).waitFor()
    } finally {
      select.mockRestore()
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test(
  {
    name: 'Chat presents early results as inert Markdown and takes feedback before draft review',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, say, get, close, execution, calls, store } = await fixture()
    const { select } = simulatedModel({ ...conversation[1], reply: 'I’ll start with **two examples**.' })
    const sample =
      '**First results**\n\n- **North branch** has an opening date.\n- South branch is pending.\n\n[Source](https://example.org) ![Photo](https://example.org/pixel) <img src="/beacon">'
    const correction = 'Please group the rest by city.'
    const followUp = 'Put the opening date first.'
    execution.draft = async (context) => {
      calls.push(context)
      return calls.length === 3
        ? { draft: answer, summary: 'Updated.', question: '' }
        : {
            draft: '',
            summary: context.feedback ? 'Grouped by city.' : sample,
            question: '',
            progress: { notes: 'Internal checkpoint', resumeInMinutes: 30 },
          }
    }
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const first = AgentChat.parse(await (await say(message(brief))).json())
      await get(first.selected!.id)
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1160, height: 850 } })
      page.setDefaultTimeout(10000)
      const loads: string[] = []
      page.on('request', (request) => {
        if (/example\.org|\/beacon/.test(request.url())) loads.push(request.url())
      })
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas')
      const region = page.getByRole('region', { name: 'Chat with Atlas' })
      await region.getByText('In progress', { exact: true }).waitFor()
      const list = region.locator('.sky-assignment-review ul')
      await list.waitFor()
      await maybeScreenshot(page, 'agent-progress.png')
      const selection = await list.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const current = window.getSelection()!
        current.removeAllRanges()
        current.addRange(range)
        return current.toString()
      })
      await page.waitForResponse((r) => r.url().endsWith('/atlas/chat') && r.request().method() === 'GET')
      await page.setViewportSize({ width: 390, height: 844 })
      await maybeScreenshot(page, 'agent-progress-phone.png')
      assert({
        given: 'a saved result with image markup and a refresh while the owner is reading',
        should: 'format text and lists, keep selection, fit a phone and expose no guest links, requests or notes',
        actual: [
          await region.locator('.sky-turn strong').innerText(),
          await list.locator('li').count(),
          await list.locator('strong').innerText(),
          await region.locator('.sky-agent-prose :is(a,img)').count(),
          loads,
          await region.getByText('Internal checkpoint').count(),
          (await page.evaluate(() => window.getSelection()?.toString())) === selection && !!selection,
          await region.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ],
        expected: ['two examples', 2, 'North branch', 0, [], 0, true, true],
      })
      await region.getByRole('button', { name: 'Give feedback' }).click()
      await page.keyboard.type(correction)
      await region.getByRole('button', { name: 'Send feedback' }).click()
      await region.getByText('Grouped by city.').waitFor()
      const pending = (await store.get(first.selected!.id))!
      pending.assignment!.progress!.waitForAction = 'example-receipt'
      await store.put(pending, pending.revision)
      const title = await page.title()
      await region.getByRole('link', { name: 'View work · Library opening' }).click()
      const work = page.getByRole('region', { name: 'Work with Atlas' })
      await work.getByText('Waiting for a result', { exact: true }).waitFor()
      await work.getByText(/Sky checks the pending actions/).waitFor()
      await work.getByRole('button', { name: 'Give feedback' }).click()
      await work.getByLabel('Feedback for the next step').fill(followUp)
      await work.getByRole('button', { name: 'Send feedback' }).click()
      await work.getByRole('button', { name: 'Approve draft' }).waitFor()
      assert({
        given: 'the owner directing the next step through Chat and then Work',
        should: 'continue one project with both corrections and retain final approval',
        actual: [
          calls.length,
          calls[1]?.feedback,
          calls[2]?.feedback,
          new Set(calls.map((call) => call.projectId)).size,
          title,
          await page.title(),
        ],
        expected: [
          3,
          correction,
          correction + '\n\n' + followUp,
          1,
          'sky · Chat · Atlas · Agents',
          'sky · Library opening · Atlas · Agents',
        ],
      })
    } finally {
      select.mockRestore()
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test(
  {
    name: 'Work and Needs You respect an explicit owner limit and keep saved feedback',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, send, say, store, get, execution, close, calls, root } = await fixture()
    const feedback = 'Please use a table for every section.'
    const next = 'Revisit earlier sections and show a revised example.'
    store.interpretFeedback = async () => ({ scope: 'assignment', next })
    execution.draft = async (context) => {
      calls.push(context)
      return context.feedback
        ? { draft: answer, question: '', summary: 'Updated.' }
        : {
            draft: '',
            summary: 'First section ready.',
            question: '',
            progress: { notes: 'Review the other sections.' },
          }
    }
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const id = AssignmentReport.parse(await (await send(handoff())).json()).selected!.id
      await get(id)
      store.agentConfigFile = path.join(root, 'config.jsonc')
      await writeFile(
        store.agentConfigFile,
        JSON.stringify({
          agent: { name, role: pressRelations.role, work: { minutes: 20, missions: 4, runsPerDay: 1 } },
        }),
      )
      const limited = await get(id)
      const saved = AgentChat.parse(
        await (
          await say({ ...message(feedback, { id, revision: limited.steeringRevision! }), asFeedback: true })
        ).json(),
      )
      await get(id)
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing test address')
      const origin = 'http://127.0.0.1:' + address.port
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1080, height: 820 } })
      page.setDefaultTimeout(10000)
      await page.goto(origin + '/agents/atlas/work/' + id)
      const notice = page.locator('.sky-assignment-limit:visible')
      await notice.getByText('Daily limit reached').waitFor()
      await notice.getByText('1 of 1 attempts used', { exact: false }).waitFor()
      await notice.getByText(next).waitFor()
      const direct = await page.title()
      await maybeScreenshot(page, 'agent-daily-limit.png')
      await page.goto(origin + '/agents/atlas')
      await page.getByRole('link', { name: 'Assignment at daily limit' }).click()
      await notice.getByText('Daily limit reached').waitFor()
      await page.goto(origin + '/needs-you')
      await notice.getByText('Daily limit reached').waitFor()
      await page.goto(origin + '/agents/atlas/work/' + id)
      await page.getByRole('link', { name: 'All work' }).click()
      await notice.waitFor()
      await page.getByRole('link', { name: 'Needs You', exact: true }).last().click()
      await notice.waitFor()
      const needs = await page.title()
      await page.goBack()
      await notice.waitFor()
      const list = await page.title()
      await page.goForward()
      await notice.waitFor()
      await page.setViewportSize({ width: 390, height: 820 })
      await maybeScreenshot(page, 'agent-limit-mobile.png')
      const fits = await notice.evaluate((el) => el.scrollWidth <= el.clientWidth)
      const result = await get(id)
      assert({
        given: 'assignment feedback at the owner’s explicit limit',
        should: 'show the reason on both pages, preserve navigation and keep feedback queued without a boost control',
        actual: [
          saved.turns.at(-1)?.reply.includes(next),
          direct,
          needs,
          list,
          fits,
          calls.length,
          await page.getByRole('button', { name: 'Add 5 runs today' }).count(),
          result.feedbackStatus?.status,
          await notice.getByRole('link', { name: 'Manage work limits' }).getAttribute('href'),
          result.dailyLimit?.used,
          (await store.getGrant(id)).maxRunsPerDay,
        ],
        expected: [
          true,
          'sky · Library opening · Atlas · Agents',
          'sky · Needs You · Atlas · Agents',
          'sky · Work · Atlas · Agents',
          true,
          1,
          0,
          'saved',
          '/agents/atlas/settings/machine',
          1,
          undefined,
        ],
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test('a sample appears in Chat mid-run and guidance supersedes the old result without approval or a duplicate project', async () => {
  const { store, say, history, get, close, runs, execution } = await fixture()
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const sample = { summary: 'First entry has two editions.', question: 'Would you like both editions listed?' }
  const feedback = 'Only the newest edition, with its publication year.'
  store.interpretFeedback = async () => ({ scope: 'item', next: 'List the latest edition.', answerQuote: feedback })
  const { model, select } = simulatedModel(conversation[1], conversation[0], { ...conversation[2], intent: 'steer' })
  const inputs: Record<string, unknown>[] = []
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const lock = spyOn(software, 'betweenUpdates').mockImplementation(async (run) => run())
  try {
    execution.draft = async (context, _signal, checks) => {
      inputs.push(context)
      if (context.feedback) return { summary: 'Updated', draft: answer, question: '' }
      await checks!.share!(sample)
      ready.resolve()
      await release.promise
      return { summary: 'Old draft', draft: 'Outdated draft', question: '' }
    }
    const id = AgentChat.parse(await (await say(message(brief))).json()).selected!.id
    await Promise.race([
      ready.promise,
      runs[0].then((run) => {
        throw new Error(run.error ?? run.summary)
      }),
    ])
    const working = (await history()).selected!
    const target = { id, revision: working.steeringRevision! }
    const discussion = AgentChat.parse(await (await say(message('What is the current count?', target))).json())
    const guide = message(feedback, target)
    const receipt = AgentChat.parse(await (await say(guide)).json())
    const retry = await say(guide)
    const stale = await say({ ...message('Use a different format.', target), asFeedback: true })
    release.resolve()
    await Promise.all(runs)
    const after = (await store.get(id))!
    assert({
      given: 'a question, a correction, a delivery retry and a stale correction while the old turn is still running',
      should: 'publish the sample, retain only the owner correction once and discard the old draft without failing',
      actual: [
        working.status,
        working.preview,
        discussion.selected?.feedback,
        discussion.turns.at(-1)?.workId,
        receipt.turns.at(-1)?.workId,
        receipt.selected?.feedback,
        receipt.selected?.preview,
        retry.status,
        stale.status,
        model.turns.length,
        (await store.list()).length,
        after.artifacts.length,
        after.sky!.error,
        after.assignment?.approvedDigest,
        after.history.filter((e) => e.kind === 'steer').length,
      ],
      expected: ['working', sample, '', undefined, id, feedback, undefined, 200, 409, 3, 1, 0, undefined, undefined, 1],
    })
    await runAssignment({ store, id, now, trigger: 'scheduled', ...execution })
    const review = await get(id)
    assert({
      given: 'the next scheduled check',
      should: 'carry the original sample and exact correction forward, then wait for normal review',
      actual: [inputs[1]?.feedback, inputs[1]?.clarifications, review.status, review.steeringRevision, review.draft],
      expected: [
        feedback,
        [{ question: sample.summary + '\n\n' + sample.question, answer: feedback }],
        'review',
        undefined,
        answer,
      ],
    })
  } finally {
    release.resolve()
    lock.mockRestore()
    guest.mockRestore()
    select.mockRestore()
    await close()
  }
})

test('A reply to a blocking question cannot consume an unrelated sample in Chat', async () => {
  const { say, get, close, execution, store } = await fixture()
  const { select } = simulatedModel(conversation[1], conversation[2])
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const lock = spyOn(software, 'betweenUpdates').mockImplementation(async (run) => run())
  try {
    execution.draft = async (context, _signal, checks) => {
      if (context.feedback) return { summary: 'Updated.', draft: answer, question: '' }
      await checks!.share!({ summary: 'First sentence.', question: 'Which headline do you prefer?' })
      return { summary: 'Need one fact.', draft: '', question }
    }
    const id = AgentChat.parse(await (await say(message(brief))).json()).selected!.id
    const waiting = await get(id)
    const replied = await say(message(answer, waiting))
    const revised = await get(id)
    const record = await store.get(id)
    assert({
      given: 'an answer addressed to the waiting revision with an earlier feedback request still open',
      should: 'revise the draft and keep the original sample available',
      actual: [
        waiting.status,
        !!waiting.steeringRevision,
        replied.status,
        revised.status,
        revised.steeringRevision === waiting.steeringRevision,
        record?.history.findLast((entry) => entry.actor === 'human')?.kind,
      ],
      expected: ['waiting', true, 200, 'review', true, 'revise'],
    })
  } finally {
    lock.mockRestore()
    guest.mockRestore()
    select.mockRestore()
    await close()
  }
})

test('feedback on a sample wakes a scheduled continuation and keeps the private checkpoint', async () => {
  const { say, get, close, execution, calls, guest } = await fixture()
  const { model, select } = simulatedModel(conversation[1])
  const notes = 'Resume from entry four.'
  const feedback = 'Please shorten the examples.'
  try {
    execution.draft = async (context) => {
      calls.push(context)
      return context.feedback
        ? { summary: 'Changed.', draft: answer, question: '' }
        : { summary: 'Three entries checked.', progress: { notes, resumeInMinutes: 60 }, draft: '', question: '' }
    }
    const original = AgentChat.parse(await (await say(message(brief))).json()).selected!
    const queued = await get(original.id)
    const legacy = AgentChat.parse(await (await guest.request('http://localhost/agents/_api/_self/chat')).json())
    const target = { id: original.id, revision: original.steeringRevision! }
    const guide = { ...message(feedback, target), asFeedback: true }
    const accepted = await say(guide)
    const review = await get(original.id)
    const invalid = await say({ ...message('Approved.', review), asFeedback: true })
    assert({
      given:
        'a feedback message started before a progress checkpoint, and an attempted steering command on a final draft',
      should: 'bypass the delay and classifier, preserve the checkpoint and never authorize final approval',
      actual: [
        queued.status,
        queued.resumeAt,
        queued.steeringRevision === target.revision,
        JSON.stringify(queued).includes(notes),
        legacy.selected?.steeringRevision,
        legacy.selected?.resumeAt,
        accepted.status,
        calls[1]?.feedback,
        calls[1]?.progress,
        model.turns.length,
        review.status,
        invalid.status,
      ],
      expected: [
        'queued',
        today + ' 10:00',
        true,
        false,
        undefined,
        undefined,
        200,
        feedback,
        { summary: queued.summary, notes, resumeAt: queued.resumeAt },
        1,
        'review',
        409,
      ],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('a canceled assignment cannot commit a late model result or launch again on a retry', async () => {
  const { store, send, get, close, runs, execution } = await fixture()
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  try {
    execution.draft = async () => {
      started.resolve()
      await finish.promise
      return { summary: 'Finished', draft: answer, question: '' }
    }
    const input = handoff()
    const receipt = AssignmentReport.parse(await (await send(input)).json()).selected!
    await started.promise
    const canceled = await send({ id: receipt.id, revision: receipt.revision, action: 'cancel' })
    finish.resolve()
    const after = await get(receipt.id)
    await send(input)
    assert({
      given: 'an owner canceling while drafting is underway and a repeated submission',
      should: 'preserve cancellation, discard the stale result and avoid new work',
      actual: [canceled.status, after.status, runs.length, (await store.get(receipt.id))?.artifacts.length],
      expected: [200, 'canceled', 1, 0],
    })
  } finally {
    finish.resolve()
    await close()
  }
})

test('a failed attempt can be retried and a failed quality check triggers an unattended revision', async () => {
  const { store, send, get, close, execution } = await fixture()
  try {
    let attempts = 0
    execution.draft = async (context) => {
      if (++attempts === 1) throw new Error('Synthetic provider failure')
      if (attempts === 2) return { summary: 'Initial draft', draft: 'The library is opening.', question: '' }
      if (context.qualityCheck !== 'Include the date.') throw new Error('Expected feedback from verification')
      return { summary: 'Revised', draft: answer, question: '' }
    }
    const verify = execution.verifyAction!
    execution.verifyAction = async (context, signal) =>
      attempts > 2
        ? verify(context, signal)
        : {
            satisfied: false,
            rationale: 'Include the date.',
            artifactEvidence: ['The library is opening.'],
            sourceEvidence: [],
            missingInputs: [],
            requiresExternalResult: false,
          }
    const receipt = AssignmentReport.parse(
      await (await send({ ...handoff(), brief: brief + ' ' + answer })).json(),
    ).selected!
    const failed = await get(receipt.id)
    await send({ action: 'retry', id: receipt.id, revision: failed.revision })
    const queued = await get(receipt.id)
    const early = await scanAssignments({ store, now: '2026-01-12 09:05', ...execution })
    const later = await scanAssignments({ store, now: '2026-01-12 09:20', ...execution })
    const ready = await get(receipt.id)
    assert({
      given: 'an unavailable provider followed by an incomplete draft',
      should: 'expose the failure and use the first available check to revise once',
      actual: [
        failed.status,
        failed.summary.includes('Synthetic provider failure'),
        queued.status,
        early.reviewed,
        later.reviewed,
        ready.status,
        attempts,
        ready.draft.trim(),
      ],
      expected: ['failed', false, 'queued', 1, 0, 'review', 3, answer],
    })
  } finally {
    await close()
  }
})

test('a waiting agent picks up new shared evidence without an owner reply and stops at review', async () => {
  const { store, send, get, close, execution } = await fixture()
  try {
    let source = {
      id: 'shared-0123456789abcdef',
      version: 'a'.repeat(64),
      title: 'Library meeting',
      content: 'The date is still provisional.',
      truncated: false,
    }
    store.sharedSources = async () => [source]
    const questions: unknown[] = []
    execution.draft = async (context) => {
      questions.push(context.outstandingQuestion)
      const confirmed = JSON.stringify(context.sharedDocuments).includes(answer)
      return { summary: 'Opening announcement', draft: answer, question: confirmed ? '' : question }
    }
    const receipt = AssignmentReport.parse(await (await send(handoff())).json()).selected!
    const waiting = await get(receipt.id)
    const scan = (time: string) => scanAssignments({ store, now: today + ' ' + time, ...execution })
    const before = await scan('09:30')
    source = { ...source, content: answer, version: 'b'.repeat(64) }
    const resumed = await scan('09:35')
    const review = await get(receipt.id)
    source = { ...source, version: 'c'.repeat(64) }
    const after = await scan('10:00')
    const stale = await send({ action: 'revise', id: receipt.id, revision: waiting.revision, feedback: 'Too late.' })
    assert({
      given: 'an outstanding question, an updated transcript confirming the existing text, then another edit',
      should: 'recheck the same draft once and protect it from stale replies and further automatic changes',
      actual: [
        waiting.status,
        before.skipped,
        resumed.reviewed,
        review.status,
        review.draft.trim(),
        after.skipped,
        (await store.get(receipt.id))!.artifacts.length,
        questions,
        stale.status,
      ],
      expected: ['waiting', 1, 1, 'review', answer, 1, 1, [undefined, question], 409],
    })
  } finally {
    await close()
  }
})

test('Work explains a pause or an on-request role without starting a check', async () => {
  const { switches, profile, owner, store, close } = await fixture()
  const read = async () => AssignmentReport.parse(await (await owner.request('http://localhost' + endpoint)).json())
  try {
    switches.heartbeatPaused = true
    const paused = await read()
    switches.heartbeatPaused = false
    store.agentConfigFile = path.join(path.dirname(profile), 'test-config.jsonc')
    await writeFile(
      store.agentConfigFile,
      JSON.stringify({
        agent: { name, role: pressRelations.role, workPolicy: { ...defaultWorkPolicy, initiative: false } },
      }),
    )
    const waiting = await read()
    assert({
      given: 'an owner opening Work with a paused automation, then an explicit wait preference',
      should: 'explain why there is no new work without causing any',
      actual: [
        paused.heartbeat,
        paused.initiative?.includes('Heartbeat is paused'),
        waiting.initiative?.includes('waits for your request'),
        (await store.list()).length,
      ],
      expected: ['heartbeat', true, true, 0],
    })
  } finally {
    await close()
  }
})

test('an agent asked for suggestions only waits for an owner answer, even after new evidence arrives', async () => {
  const { store, profile, timeDir, history, send, get, execution, calls, close, heartbeat } = await fixture()
  const duty = 'Suggest an announcement when the library confirms its opening date.'
  const source = {
    id: 'shared-0123456789abcdef',
    version: 'a'.repeat(64),
    title: 'Library meeting',
    content: answer,
    truncated: false,
  }
  try {
    await writeFile(profile, duty)
    store.agentConfigFile = path.join(path.dirname(profile), 'test-config.jsonc')
    await writeFile(
      store.agentConfigFile,
      JSON.stringify({
        agent: { name, role: pressRelations.role, workPolicy: { ...defaultWorkPolicy, checkFirst: true } },
      }),
    )
    store.sharedSources = async () => [source]
    const proposal = await scanInitiative(
      {
        store,
        identity: () => ({ name, role: pressRelations.role }),
        heartbeat,
        changes: async () => [source],
        plan: async () => ({
          summary: 'The date is confirmed. I recommend preparing the announcement now.',
          task: {
            title: 'Library announcement',
            objective: brief,
            sourceId: source.id,
            quote: answer,
            roleQuote: duty,
            askFirst: false,
          },
        }),
        planDay: (id, activityId, day, revision) =>
          planWorkstreamDay({ store, timeDir, actor: 'sky', now: () => now }, id, activityId, day, revision),
      },
      now,
    )
    const conversation = await history()
    const proposed = await get(conversation.items.find((item) => item.title === 'Library announcement')!.id)
    assert({
      given: 'an independently suggested assignment pending approval',
      should: 'leave Chat without a reply target while the proposal is held in Work',
      actual: conversation.selected,
      expected: undefined,
    })
    source.version = 'b'.repeat(64)
    await scanAssignments({ store, now: today + ' 09:05', ...execution })
    const drafts = calls.length
    execution.verifyAction = async () => ({
      satisfied: true,
      artifactEvidence: [answer],
      sourceEvidence: [{ sourceId: source.id, quote: answer }],
      rationale: 'The announcement cites the confirmed date.',
      missingInputs: [],
      requiresExternalResult: false,
    })
    const revision = await send({
      action: 'revise',
      id: proposed.id,
      revision: proposed.revision,
      feedback: 'Do not start. Show the approach.',
    })
    const held = await get(proposed.id)
    const stale = await send({ action: 'approveApproach', id: proposed.id, revision: proposed.revision })
    assert({
      given: 'a request to revise a held proposal and a stale approval',
      should: 'retain the hold on the new approach',
      actual: [revision.status, held.status, held.awaitingGoAhead, stale.status, calls.length],
      expected: [200, 'waiting', true, 409, 0],
    })
    const response = await send({ action: 'approveApproach', id: proposed.id, revision: held.revision })
    const ready = await get(proposed.id)
    assert({
      given: 'a new suggestion, more evidence and an explicit answer',
      should: 'only draft the same assignment after the owner approves its current approach',
      actual: [
        proposal.outcome,
        proposed.status,
        proposed.summary.includes('Proposed approach'),
        proposed.draft,
        drafts,
        response.status,
        calls.length,
        ready.status,
        (await store.list()).length,
      ],
      expected: ['acted', 'waiting', true, '', 0, 200, 1, 'review', 1],
    })
  } finally {
    await close()
  }
})

test('a missing recipient or a mismatched VM cannot receive the assignment', async () => {
  const { send, root, close, runs } = await fixture()
  try {
    await writeFile(
      path.join(root, 'config.jsonc'),
      JSON.stringify({ agent: { name: 'Studio', role: pressRelations.role } }),
    )
    const mismatch = await send(handoff())
    await writeFile(path.join(root, 'config.jsonc'), '{}')
    const absent = await send(handoff())
    assert({
      given: 'a different agent and a personal installation on the registered port',
      should: 'fail the identity check before delivering any work',
      actual: [mismatch.status, absent.status, runs.length],
      expected: [409, 409, 0],
    })
  } finally {
    await close()
  }
})

function simulatedModel(...results: unknown[]) {
  const turns: MockLanguageModelV4['doGenerateCalls'] = []
  let acknowledgment: string | undefined
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      if (acknowledgment !== undefined) {
        const reply = acknowledgment
        acknowledgment = undefined
        return chatStep(reply)
      }
      turns.push(options)
      const { reply, pause, ...command } = results.shift() as { reply: string; intent: string; pause?: Promise<void> }
      if (command.intent === 'reply') return chatStep(reply, pause)
      acknowledgment = reply
      return chatStep({ name: 'prepare_action', input: command })
    },
    doGenerate: async (options) => {
      turns.push(options)
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(results.shift()) }],
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }
    },
  })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  return { model: Object.assign(model, { turns }), select }
}

test(
  {
    name: 'Agent mode starts a cited duty with the browser closed and exposes it in Work for review',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, close, store, timeDir, profile, heartbeat } = await fixture()
    const instruction = 'Prepare a sample library announcement each Monday.'
    const title = 'Library announcement'
    const { model, select } = simulatedModel(
      {
        summary: 'The Monday draft is due.',
        task: { title, objective: 'Draft a sample announcement.', sourceId: 'profile', quote: instruction },
      },
      { summary: 'Sample ready.', draft: 'Welcome to the library.', question: '' },
      {
        satisfied: true,
        rationale: 'A private sample is ready.',
        artifactEvidence: ['Welcome to the library.'],
        sourceEvidence: [{ sourceId: 'profile', quote: instruction }],
        missingInputs: [],
        requiresOwnerReview: true,
        executions: [],
        requiresExternalResult: false,
      },
    )
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      const url = 'http://127.0.0.1:' + address.port + '/agents/atlas/work'
      browser = await launchSharedBrowser()
      const setup = await browser.newPage({ viewport: { width: 390, height: 844 } })
      setup.setDefaultTimeout(8000)
      await setup.goto(url)
      await setup.getByText(/Heartbeat will check the agent’s responsibilities/).waitFor()
      const link = await setup.getByRole('link', { name: /Open Heartbeat/ }).getAttribute('href')
      const switches = await setup.getByRole('switch').count()
      const fits = await setup.locator('.sky-agents').evaluate((el) => el.scrollWidth <= el.clientWidth)
      await setup.close()
      await writeFile(profile, instruction)
      await scanInitiative(
        {
          store,
          identity: () => ({ name, role: pressRelations.role }),
          heartbeat,
          changes: async () => [],
          planDay: (id, activityId, day, revision) =>
            planWorkstreamDay({ store, timeDir, actor: 'sky', now: () => now }, id, activityId, day, revision),
        },
        now,
      )
      const result = await scanAssignments({ store, now })
      const page = await browser.newPage()
      page.setDefaultTimeout(8000)
      await page.goto(url)
      const work = page.getByRole('region', { name: 'Work with Atlas' })
      const row = work.getByRole('link', { name: /Library announcement/ })
      await row.waitFor()
      const direct = await page.title()
      await row.click()
      await work.getByRole('button', { name: 'Approve draft' }).waitFor()
      await work.getByText('Brief', { exact: true }).click()
      const cited = await work.getByText(/Started automatically/).innerText()
      await page.goBack()
      await row.waitFor()
      await page.goForward()
      await work.getByRole('button', { name: 'Approve draft' }).waitFor()
      const detailTitle = await page.title()
      await page.getByRole('navigation', { name: 'Atlas' }).getByRole('link', { name: 'Chat' }).click()
      const conversation = page.getByRole('region', { name: 'Chat with Atlas' })
      await conversation.locator('.sky-agent-chat-start').waitFor()
      const tabs = page.getByRole('navigation', { name: 'Atlas' })
      const requests = tabs.getByRole('link', { name: 'Needs You', exact: true })
      await requests.getByText('1').waitFor()
      const autoInserted = await conversation.locator('.sky-assignment-review, .sky-turn-user').count()
      await requests.click()
      const list = page.getByRole('region', { name: 'Needs You', exact: true })
      await list.getByText('Finished', { exact: true }).waitFor()
      await list.getByRole('button', { name: 'Review' }).click()
      await page.getByRole('dialog').getByText('Welcome to the library.', { exact: true }).waitFor()
      assert({
        given: 'a recurring responsibility in About Me and a scheduled pass with no chat, then browser history',
        should: 'keep Chat clear and show the cited draft in Work and Needs You without an owner turn',
        actual: [
          fits,
          link === '/agents/atlas/heartbeat',
          switches,
          result.reviewed,
          model.turns.length,
          select.mock.calls.map(([role]) => role),
          cited.includes(instruction),
          direct,
          detailTitle,
          autoInserted,
        ],
        expected: [
          true,
          true,
          0,
          1,
          3,
          ['reasoning', 'reasoning', 'reasoning'],
          true,
          'sky · Work · Atlas · Agents',
          'sky · Library announcement · Atlas · Agents',
          0,
        ],
      })
    } finally {
      select.mockRestore()
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test('drafting and verification use the guest Reasoning role and only this assignment', async () => {
  const { send, get, store, close, execution } = await fixture()
  const { model, select } = simulatedModel(
    { draft: answer, summary: 'Opening confirmed.', question: '' },
    {
      satisfied: true,
      artifactEvidence: [answer],
      sourceEvidence: [{ sourceId: 'brief', quote: answer }],
      rationale: 'The date matches the brief.',
      missingInputs: [],
      requiresOwnerReview: true,
      executions: [],
      requiresExternalResult: false,
    },
  )
  try {
    delete execution.draft
    delete execution.verifyAction
    await store.create({ title: 'Unrelated guest project', intent: 'Unrelated document' }, now)
    const submitted = AssignmentReport.parse(
      await (await send({ ...handoff(), brief: brief + ' ' + answer })).json(),
    ).selected!
    const item = await get(submitted.id)
    const prompts = model.turns.map((call) => JSON.stringify(call.prompt))
    assert({
      given: 'the actual generation pipeline with a simulated model at the provider boundary',
      should: 'draft, verify the supplied evidence and keep unrelated context out of both prompts',
      actual: [
        item.status,
        select.mock.calls.map((call) => call[0]),
        prompts.map((text) => [text.includes(brief), text.includes('Unrelated guest project')]),
      ],
      expected: [
        'review',
        ['reasoning', 'reasoning'],
        [
          [true, false],
          [true, false],
        ],
      ],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('Live Chat streams a partial answer across both hops before it has a receipt', async () => {
  const { owner, history, close } = await fixture()
  const released = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const input = message('Which draft is current?')
  const model = new MockLanguageModelV4({
    doStream: async () => chatStep('Current draft checked.', released.promise),
  })
  const select = spyOn(models, 'aiModel').mockReturnValue({ model })
  const send = async () => {
    const response = await owner.request('http://localhost' + chat, {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json', accept: chatStreamType },
      body: JSON.stringify(input),
    })
    return readChatStream(response, 'atlas', input.requestId, observe, (value) => AgentChat.parse(value))
  }
  const events: ChatProgress[] = []
  function observe(e: ChatProgress) {
    events.push(e)
    if (e.type === 'text-delta') started.resolve()
  }
  try {
    const done = send()
    const timeout = AbortSignal.timeout(4000)
    await Promise.race([
      started.promise,
      done,
      new Promise<void>((resolve) => timeout.addEventListener('abort', () => resolve(), { once: true })),
    ])
    const preview = events
      .filter((e) => e.type === 'text-delta')
      .map((e) => e.text)
      .join('')
    const saved = await history()
    released.resolve()
    const receipt = await done
    const replay = await send()
    assert({
      given: 'a paused model stream and a retry using the same message ID',
      should: 'show only the partial reply while pending and persist the complete response once',
      actual: [preview, saved.turns.length, receipt.turns[0]?.reply, replay.turns.length, model.doStreamCalls.length],
      expected: ['Current ', 0, 'Current draft checked.', 1, 1],
    })
  } finally {
    released.resolve()
    select.mockRestore()
    await close()
  }
})

test('a direct conversation delegates only actual work and treats the project as the source of truth', async () => {
  const { store, say, history, get, send, close, calls } = await fixture()
  const { model, select } = simulatedModel(
    conversation[0],
    { ...conversation[1], sources: [1] },
    conversation[0],
    conversation[2],
    conversation[0],
  )
  try {
    await store.create({ title: 'Unrelated guest project', intent: 'Private note' }, now)
    const first = message('Our library is opening. How would you position it?')
    const adviceOnly = AgentChat.parse(await (await say(first)).json())
    const replay = await say(first)
    const changed = await say({ ...first, text: 'Something else' })
    assert({
      given: 'a conversation, repeated delivery, and attempted reuse of its request identifier',
      should: 'answer once and leave projects untouched',
      actual: [
        adviceOnly.turns[0].reply,
        adviceOnly.items.length,
        replay.status,
        changed.status,
        model.turns.length,
        calls.length,
        (await store.list()).length,
      ],
      expected: [advice, 0, 200, 409, 1, 0, 1],
    })
    const create = message(brief)
    const committed = AgentChat.parse(await (await say(create)).json())
    const id = committed.turns[1].workId!
    const waiting = await get(id)
    await say(create)
    const stillWaiting = AgentChat.parse(await (await say(message('Why this angle?', waiting))).json())
    const revise = message(answer, waiting)
    const accepted = await say(revise)
    const review = await get(id)
    const repeated = await say(revise)
    const stale = await say(message('Different date', waiting))
    await say(message('Looks good. Can you publish?', review))
    const confirmed = await history()
    const approval = await send({ action: 'approve', id, revision: review.revision })
    const done = await history()
    const prompts = model.turns.map((call) => JSON.stringify(call.prompt))
    assert({
      given: 'a request referring to prior owner text, a question, feedback, stale input and conversational approval',
      should: 'keep one project, use original sources, and wait for explicit versioned approval',
      actual: [
        waiting.brief,
        waiting.due,
        stillWaiting.selected?.status,
        accepted.status,
        repeated.status,
        stale.status,
        confirmed.selected?.status,
        confirmed.selected?.feedback,
        confirmed.items.length,
        confirmed.turns[3].question,
        confirmed.turns[3].workId,
        calls.length,
        calls[1].clarifications,
        approval.status,
        done.selected?.status,
        prompts.length,
        prompts.some((text) => text.includes('Unrelated guest project')),
        prompts[0].includes('Prepare sourced announcements'),
        prompts[1].includes(first.text),
        prompts[3].includes(question),
        select.mock.calls.every(([role]) => role === 'reasoning'),
      ],
      expected: [
        first.text + '\n\n' + brief,
        '2026-01-20',
        'waiting',
        200,
        200,
        409,
        'review',
        answer,
        1,
        question,
        id,
        2,
        [{ question, answer }],
        200,
        'approved',
        5,
        false,
        true,
        true,
        true,
        true,
      ],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('an older guest must confirm support before the owner forwards document text', async () => {
  const { say, agent, close } = await fixture()
  const methods: string[] = []
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      methods.push(request.method)
      return Response.json({ protocol: 1, agent: agent.key, turns: [], items: [] })
    },
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No test address')
    agent.port = address.port
    const response = await say({ ...message(brief), document: { name: 'Facts.txt', text: 'Private facts' } })
    assert({
      given: 'a guest that confirms its identity without attachment support',
      should: 'stop before sending the message and explain how to update',
      actual: [methods, response.status, (await response.text()).includes('Sky update')],
      expected: [['GET'], 409, true],
    })
  } finally {
    if ('closeAllConnections' in server) server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await close()
  }
})

test('document handoff binds the reviewed contents to a message and a private assignment', async () => {
  const { owner, guest, say, history, get, close, calls } = await fixture()
  const { select } = simulatedModel(conversation[0], { ...conversation[1], sources: [1] }, conversation[2])
  try {
    const url = 'http://localhost/agents/_api/document'
    const form = new FormData()
    const document = { name: 'Source.md', text: 'Sample facts. ' + '文'.repeat(23_000) }
    form.set('file', new File([document.text], document.name))
    const preview = (origin: string) => ({ method: 'POST', headers: { origin }, body: form })
    const foreign = await owner.request(url, preview('https://example.org'))
    const nested = await guest.request(url, preview('http://localhost'))
    const local = await owner.request(url, preview('http://localhost'))
    const input = { ...message('What is missing?'), document }
    const invalid = await say({ ...input, document: { ...document, path: 'private' } })
    const first = await say(input)
    const replay = await say(input)
    const conflict = await say({ ...input, document: { ...document, text: 'different' } })
    const accepted = AgentChat.parse(await (await say(message(brief))).json())
    const waiting = await get(accepted.selected!.id)
    const revised = { name: 'Revised.md', text: answer }
    await say({ ...message(answer, waiting), document: revised })
    const reviewed = await get(waiting.id)
    const report = await history()
    assert({
      given: 'a document larger than the normal JSON limit and a revision with a replacement source',
      should: 'limit preview to the owner, deduplicate unchanged attempts and keep all attachment bodies private',
      actual: [
        foreign.status,
        nested.status,
        local.status,
        ((await local.json()) as typeof document).text === document.text,
        invalid.status,
        first.status,
        replay.status,
        conflict.status,
        calls[0]?.attachedDocument,
        calls[1]?.attachedDocument,
        reviewed.status,
        report.turns.map((t) => t.documentName),
        JSON.stringify(report).includes(document.text),
      ],
      expected: [
        403,
        403,
        200,
        true,
        400,
        200,
        200,
        409,
        document,
        revised,
        'review',
        [document.name, undefined, revised.name],
        false,
      ],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('the chat bridge rejects extra authority, reverse requests, a different recipient and model-supplied approval', async () => {
  const { guest, owner, root, store, say, send, close } = await fixture()
  const fake = { ...conversation[0], intent: 'approve', id: 'Atlas' }
  const { model, select } = simulatedModel(fake, fake)
  try {
    const input = message('Can you help?')
    const foreign = await send(input, 'https://example.org', chat)
    const extra = await say({ ...input, action: 'approve', url: 'https://example.org', context: ['private'] })
    const reverse = await guest.request('http://localhost' + chat)
    const self = await owner.request('http://localhost/agents/_api/_self/chat')
    const invalid = await say(input)
    const prior = model.turns.length
    await writeFile(
      path.join(root, 'config.jsonc'),
      JSON.stringify({ agent: { name: 'Studio', role: pressRelations.role } }),
    )
    const mismatch = await say(message(brief))
    assert({
      given: 'invalid input, an invalid structured reply, and a changed VM identity',
      should: 'reject the requests without accepting work or disclosing any message to the wrong guest',
      actual: [
        foreign.status,
        extra.status,
        reverse.status,
        self.status,
        invalid.status,
        mismatch.status,
        prior > 0,
        model.turns.length === prior,
        (await store.list()).length,
      ],
      expected: [403, 400, 403, 404, 409, 409, true, true, 0],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('an interrupted chat receipt recovers the exact handoff without reinterpreting it or appending feedback twice', async () => {
  const { store, say, history, get, calls, close } = await fixture()
  const { model, select } = simulatedModel(conversation[1], conversation[2])
  const list = spyOn(store, 'list')
  try {
    const input = message(brief)
    // Interrupt the report built after each project write, before the conversation stores its receipt.
    list.mockRejectedValueOnce(new Error('Interrupted report'))
    const lost = await say(input)
    const first = AgentChat.parse(await (await say(input)).json())
    const id = first.selected!.id
    const waiting = await get(id)
    const response = message(answer, waiting)
    list.mockRejectedValueOnce(new Error('Interrupted report'))
    const lostFeedback = await say(response)
    await get(id)
    const restored = await say(response)
    const recovered = await history()
    assert({
      given: 'a new draft and its answer interrupted between project and conversation persistence',
      should: 'keep one project and two turns and execute each command once',
      actual: [
        lost.status,
        lostFeedback.status,
        restored.status,
        recovered.turns.map((item) => item.workId),
        recovered.items.length,
        recovered.selected?.feedback,
        model.turns.length,
        calls.length,
      ],
      expected: [409, 409, 200, [id, id], 1, answer, 2, 2],
    })
  } finally {
    list.mockRestore()
    select.mockRestore()
    await close()
  }
})

test('the agent conversation pages through old messages while the model only receives recent turns', async () => {
  const { store, say, history, close } = await fixture()
  const { model, select } = simulatedModel(...Array(21).fill(conversation[0]))
  try {
    for (let i = 0; i < 21; i++) await say(message('Idea number ' + i + '?'))
    const latest = await history()
    const earlier = await history('?before=' + latest.before)
    const lastPrompt = JSON.stringify(model.turns.at(-1)?.prompt)
    assert({
      given: 'a conversation longer than the latest page',
      should: 'keep earlier messages available without prompting with the entire history or creating projects',
      actual: [
        latest.turns.length,
        latest.turns[0].text,
        earlier.turns.map((turn) => turn.text),
        earlier.before,
        lastPrompt.includes('Idea number 0?'),
        lastPrompt.includes('Idea number 19?'),
        (await store.list()).length,
      ],
      expected: [20, 'Idea number 1?', ['Idea number 0?'], undefined, false, true, 0],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test('agent chat, private drafting and the independent check can cite a shared transcript', async () => {
  const { say, get, store, close, execution } = await fixture()
  const excerpt = {
    id: 'shared-0123456789abcdef',
    version: 'a'.repeat(64),
    title: 'Library meeting',
    content: '00:15 ' + answer,
    truncated: false,
  }
  const { model, select } = simulatedModel(
    conversation[1],
    { draft: answer, summary: 'Opening confirmed.', question: '' },
    {
      satisfied: true,
      artifactEvidence: [answer],
      sourceEvidence: [{ sourceId: excerpt.id, quote: answer }],
      rationale: 'The date matches the transcript.',
      missingInputs: [],
      requiresOwnerReview: true,
      executions: [],
      requiresExternalResult: false,
    },
  )
  try {
    store.sharedSources = async (q) => (q.includes('library') ? [excerpt] : [])
    delete execution.draft
    delete execution.verifyAction
    const sent = AgentChat.parse(await (await say(message(brief))).json())
    const item = await get(sent.turns[0].workId!)
    assert({
      given: 'a shared document matching the owner’s brief',
      should: 'use the same cited excerpt for the conversation, draft and evidence check',
      actual: [item.status, model.turns.map((c) => JSON.stringify(c.prompt).includes(excerpt.content))],
      expected: ['review', [true, true, true]],
    })
  } finally {
    select.mockRestore()
    await close()
  }
})

test(
  {
    name: 'A later chat reply leaves the latest private image available to open and download',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, store, close } = await fixture()
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      await store.initialize()
      const title = 'Paper Boat'
      const id = await assets.reserveImage(store.contentRoot, title, now)
      await writeFile(await assets.imagePath(store.contentRoot, id), Buffer.from(PNG_1X1_BASE64, 'base64'))
      const requestId = randomUUID()
      await mkdir(store.stateDir, { recursive: true })
      await writeFile(
        path.join(store.stateDir, 'agent-chat.json'),
        JSON.stringify([
          {
            digest: 'first',
            turn: { requestId, at: now, text: 'Draw a boat', reply: 'Here it is.', image: { title, status: 'ready' } },
            image: { id, prompt: 'A paper boat.' },
          },
          { digest: 'second', turn: { requestId: randomUUID(), at: now, text: 'Thanks', reply: 'You’re welcome.' } },
        ]),
      )
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(8000)
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas')
      const main = page.locator('.sky-agents')
      const inline = await main.getByRole('link', { name: 'Download PNG' }).getAttribute('href')
      await main.getByRole('button', { name: 'Latest image' }).click()
      const dialog = page.getByRole('dialog', { name: title })
      const downloading = page.waitForEvent('download')
      await dialog.getByRole('link', { name: 'Download PNG' }).click()
      const download = await downloading
      assert({
        given: 'a conversation reopened after another message',
        should: 'offer the original PNG from the guest without overflowing the phone layout',
        actual: [
          inline,
          download.suggestedFilename(),
          (await readFile(await download.path())).toString('base64'),
          await main.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ],
        expected: [chat + '/' + requestId + '/image', 'Paper-Boat.png', PNG_1X1_BASE64, true],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)

test('a request for an image renders once and returns only the agent’s private PNG', async () => {
  const { say, history, store, owner, guest, close } = await fixture()
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const shot = {
    intent: 'image',
    title: 'Paper Boat',
    reply: 'I’ll illustrate the boat.',
    imagePrompt: 'A blue paper boat',
    sources: [],
    due: '',
  }
  const { select } = simulatedModel(
    shot,
    { ...shot, intent: 'edit-image', imagePrompt: 'Make it red' },
    ...Array(20).fill(conversation[0]),
  )
  const tasks: assets.ImageTask[] = []
  const base = assets.imageJob(randomUUID())
  const job = spyOn(assets, 'imageJob').mockImplementation(() => ({
    ...base,
    start: async (input) => {
      tasks.push(input)
      await writeFile(await assets.imagePath(input.root, input.id), png, { flag: 'wx' })
      return { id: randomUUID(), owner: 1, status: 'complete' as const, input }
    },
  }))
  try {
    const input = message('Create one private illustration of the boat.')
    const first = await say(input)
    const repeated = await say(input)
    const edit = await say(message('Make the boat red.'))
    const report = await history()
    const route = 'http://localhost' + chat + '/' + input.requestId + '/image'
    const image = await owner.request(route)
    const reverse = await guest.request(route)
    const other = await owner.request(route.replace(input.requestId, randomUUID()))
    assert({
      given: 'generation, replay, and a follow-up edit in the direct conversation',
      should: 'reuse the first render as the sole reference, keep both versions and avoid a new assignment',
      actual: [
        first.status,
        repeated.status,
        edit.status,
        tasks.length,
        tasks[0]?.id !== tasks[1]?.id,
        tasks[1]?.reference === tasks[0]?.id,
        report.turns.map((t) => t.image?.status),
        report.items.length,
        JSON.stringify(report).includes('imagePrompt'),
        image.status,
        image.headers.get('content-type'),
        Buffer.from(await image.arrayBuffer()).equals(png),
        reverse.status,
        other.status,
      ],
      expected: [200, 200, 200, 2, true, true, ['ready', 'ready'], 0, false, 200, 'image/png', true, 404, 404],
    })
    for (let i = 0; i < 20; i++) await say(message('Another idea ' + i + '?'))
    const next = await history()
    const legacy = await guest.request('http://localhost/agents/_api/_self/chat')
    assert({
      given: 'another full page of messages after an edit',
      should: 'offer the latest render without extra turns, new jobs or changing older clients’ strict reports',
      actual: [next.turns.length, next.latestImage, tasks.length, 'latestImage' in (await legacy.json())],
      expected: [20, { requestId: report.turns[1].requestId, title: shot.title }, 2, false],
    })
    await writeFile(await assets.imagePath(store.contentRoot, tasks[0].id), '<script>alert(1)</script>')
    assert({
      given: 'a damaged asset replaced with active content',
      should: 'never serve it to the owner',
      actual: (await owner.request(route)).status,
      expected: 404,
    })
  } finally {
    select.mockRestore()
    job.mockRestore()
    await close()
  }
})

test(
  {
    name: 'Work renders progress todos, verification feedback, broker errors, and Ask for changes on completed work',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const { owner, store, host, execution, send, get, close } = await fixture()
    host.broker = {
      profile: async () => {
        throw new Error('Broker channel disconnected.')
      },
      prepare: () => undefined,
      beginWork: async () => async () => {},
    } as unknown as AgentsHost['broker']
    execution.draft = async (context) =>
      context.feedback
        ? { summary: 'Updated with your changes.', draft: 'Updated draft text.', question: '' }
        : { summary: 'Draft prepared.', draft: 'Initial verified result.', question: '' }
    execution.verifyAction = async (context) => ({
      satisfied: true,
      rationale: 'Verified against the brief.',
      artifactEvidence: [(context.artifact as { content: string }).content.trim()],
      sourceEvidence: [],
      missingInputs: [],
      requiresExternalResult: false,
    })
    const server = serve({ fetch: owner.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')

      // Create an assignment and mark it auto-completed (unapproved) with todos + verification feedback.
      const accepted = AssignmentReport.parse(
        await (await send({ ...handoff(), title: 'Catalog summary' })).json(),
      ).selected!
      const beforeComplete = await get(accepted.id)
      const work = (await store.get(accepted.id))!
      const task = work.activities.find((a) => a.id === draftActivity)!
      task.state = 'done'
      work.state = 'completed'
      work.assignment!.completedDigest = hash(beforeComplete.draft)
      updateAssignmentTodos(work, [
        { title: 'Inspect catalog', done: false },
        { title: 'Compare prices', done: false, blockedBy: 'owner' },
      ])
      updateAssignmentTodos(work, [{ title: 'Inspect catalog', done: true }])
      await store.put(work, work.revision)

      // Create a second waiting assignment with verification feedback reasons.
      execution.draft = async () => ({ summary: 'Need confirmation.', draft: '', question: 'Confirm shipping date?' })
      const waitingRes = AssignmentReport.parse(
        await (await send({ ...handoff(), title: 'Shipping brief' })).json(),
      ).selected!
      await get(waitingRes.id)
      const waitingWork = (await store.get(waitingRes.id))!
      const waitingTask = waitingWork.activities.find((a) => a.id === draftActivity)!
      waitingTask.actionVerification = {
        satisfied: false,
        rationale: 'Missing source evidence.',
        artifactEvidence: [],
        sourceEvidence: [],
        missingInputs: ['Confirm carrier window.'],
        requiresExternalResult: false,
        outcome: 'needs_review',
        reasons: ['Confirm carrier window.'],
        runId: 'run-v1',
        checkedAt: now,
        policyRevision: 'p1',
        sourceVersions: {},
      }
      await store.put(waitingWork, waitingWork.revision)

      // Restore draft generator for reopening completed work.
      execution.draft = async () => ({
        summary: 'Updated after review.',
        draft: 'Revised verified result.',
        question: '',
        todos: [{ title: 'Compare prices', done: true }],
      })

      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1240, height: 900 } })
      page.setDefaultTimeout(8000)

      // 1. Work list displays BrokerPanel problem alert even with 0 pending items.
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/work')
      await page.getByRole('region', { name: 'Pending Approvals' }).getByRole('alert').waitFor()
      const brokerAlert = await page.getByRole('region', { name: 'Pending Approvals' }).getByRole('alert').innerText()

      // 2. Waiting assignment shows Verification Feedback and attempt count.
      await page.getByRole('link', { name: /Shipping brief/ }).click()
      await page.getByRole('region', { name: 'Verification Feedback' }).getByText('Confirm carrier window.').waitFor()
      const attemptVisible = await page.getByText(/1 attempt/).isVisible()

      // 3. Auto-completed assignment shows Progress Checklist and Ask for changes, and reopens cleanly.
      await page.getByRole('link', { name: '‹ All work' }).click()
      await page.getByRole('link', { name: /Catalog summary/ }).click()
      const checklist = page.getByRole('region', { name: 'Progress Checklist' })
      await checklist.getByText('Progress · 1 of 2 done').waitFor()
      await checklist.getByText(/Waiting on your reply/).waitFor()
      await page.getByRole('button', { name: 'Ask for changes', exact: true }).click()
      await page.getByLabel('Feedback for a revision').fill('Include delivery lead times.')
      await page.getByRole('button', { name: 'Request changes', exact: true }).click()
      await page.getByRole('button', { name: 'Approve draft', exact: true }).waitFor()
      const revised = await get(accepted.id)

      // 4. Approve the draft and confirm Ask for changes is NOT available on approved work.
      await page.getByRole('button', { name: 'Approve draft', exact: true }).click()
      await page.getByText('Approved Draft', { exact: true }).waitFor()
      const askChangesOnApproved = await page.getByRole('button', { name: 'Ask for changes', exact: true }).count()

      assert({
        given: 'a broker load error, verification reasons, todos, and completed -> revised -> approved work',
        should: 'render broker error, checklist, verification feedback, reopen completed work, and lock approved work',
        actual: {
          brokerAlert: brokerAlert.length > 0,
          attemptVisible,
          revisedStatus: revised.status,
          revisedDraft: revised.draft.trim(),
          askChangesOnApproved,
        },
        expected: {
          brokerAlert: true,
          attemptVisible: true,
          revisedStatus: 'review',
          revisedDraft: 'Revised verified result.',
          askChangesOnApproved: 0,
        },
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await close()
    }
  },
)
