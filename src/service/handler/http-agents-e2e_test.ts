import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { AgentError, createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import type { InterviewReply, InterviewRequest } from '#lib/agents/interview.ts'
import { agentKey, pressRelations, waitForRequest, type AgentSummary } from '#lib/agents/types.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot, PNG_1X1_BASE64 } from './httpWysiwygE2eTestHelpers.ts'

function fixture() {
  const rows: AgentSummary[] = []
  const agents: AgentsHost = {
    prepare: async () => {},
    requireOwner: () => {},
    identity: () => undefined,
    assignmentPort: async () => {
      throw new Error('No guest in this fixture')
    },
    async portrait(key) {
      return rows.some((a) => a.key === key) ? Buffer.from(PNG_1X1_BASE64, 'base64') : null
    },
    async list() {
      return { agents: rows, available: true, timezone: 'UTC' }
    },
    async create(brief, setup) {
      const key = agentKey(brief.name)
      rows.push({
        ...brief,
        key,
        registration: key,
        ...(setup?.portrait && { portraitRequested: true, portraitPending: true }),
        timezone: 'UTC',
        port: 19001,
        status: 'running',
        message: 'Ready',
      })
      return { key }
    },
    async control(key, action) {
      const agent = rows.find((a) => a.key === key)!
      agent.status = action === 'stop' ? 'stopped' : 'running'
      agent.message = action === 'stop' ? 'Agent stopped' : 'Ready'
    },
    async withAgent(key, run) {
      const agent = rows.find((a) => a.key === key)
      if (!agent) throw new AgentError('Agent not found.')
      return run(agent)
    },
    async remove(key, registration) {
      const index = rows.findIndex((a) => a.key === key && a.registration === registration)
      if (index < 0) throw new AgentError('Agent not found.')
      rows.splice(index, 1)
    },
  }
  return { agents, rows }
}

test('the agent API accepts only local briefs, without host configuration or command overrides', async () => {
  const { agents, rows } = fixture()
  const app = createTestHttpApp(['/sample/time'], { agents })
  const post = (input: unknown, origin = 'http://localhost') =>
    app.request('http://localhost/agents/_api', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
  const foreign = await post(pressRelations, 'https://example.org')
  const pathInput = await post({ ...pressRelations, name: '../outside' })
  const override = await post({ ...pressRelations, command: 'other', mounts: [] })
  const badSetup = await post({ ...pressRelations, setup: { models: { dailyRequests: 1, dailyImages: -1 } } })
  const longDescription = await post({ ...pressRelations, setup: { portrait: true, appearance: 'x'.repeat(161) } })
  const sharing = await post({ ...pressRelations, setup: { models: { dailyRequests: 10, dailyImages: 0 } } })
  const badPrompt = await app.request('http://localhost/agents/_api/guidance', {
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ description: 'Research', exchanges: [], finish: false, attachments: ['unexpected'] }),
  })
  const ok = await post(pressRelations)
  const names = await app.request('http://localhost/agents/_api/dictation/names', {
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Atlas' }),
  })
  assert({
    given: 'a cross-origin request, an invalid name, a command override and a valid brief',
    should: 'only start the requested valid agent',
    actual: [
      foreign.status,
      pathInput.status,
      override.status,
      badSetup.status,
      longDescription.status,
      badPrompt.status,
      sharing.status,
      await names.json(),
      ok.status,
      rows.length,
    ],
    expected: [403, 400, 400, 400, 400, 400, 409, { text: 'Atlas' }, 202, 1],
  })
})

test('agent setups survive a restart, protect revisions from stale tabs and isolate creation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-agent-sessions-'))
  try {
    const { agents, rows } = fixture()
    const open = () => createTestHttpApp([path.join(root, 'time')], { agents, userDataDir: root })
    let app = open()
    const base = 'http://localhost/agents/_api'
    const sessions = base + '/builder/sessions'
    const send = (url: string, body: unknown, method = 'POST') =>
      app.request(url, {
        method,
        headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const data = {
      outcome: 'Look after the Atlas library.',
      turns: [],
      edits: {},
      portrait: false,
      selection: { ids: [], mode: 'review', recordings: false },
      requests: '10',
      images: '1',
      shared: false,
      suggest: false,
      checkFirst: true,
    }
    const original = { data, step: 'outcome' }
    const [first, second] = await Promise.all([send(sessions, original), send(sessions, original)])
    const { id, revision } = await first.json()
    const other = await second.json()
    const url = sessions + '/' + id
    const same = await send(url, { ...original, revision }, 'PUT')
    const changed = { data: { ...data, outcome: 'A revised goal' }, step: 'review', revision }
    const updated = await send(url, changed, 'PUT')
    app = open()
    const prior = await app.request(url + '?revision=1')
    const current = await app.request(url)
    const stale = await send(url, { ...original, revision }, 'PUT')
    const create = (v: number) => send(base, { ...pressRelations, session: { id, revision: v } })
    const late = await create(1)
    const successful = await create(2)
    const repeated = await create(2)
    const result = await (await app.request(url)).json()
    const invalid = await send(sessions, { ...original, data: { ...data, credentials: 'unexpected' } })
    assert({
      given: 'two identical setups started concurrently, a correction, an older tab and a completed agent',
      should: 'keep independent private transcripts, reject stale writes and create only once',
      actual: [
        first.status,
        second.status,
        other.id !== id,
        !id.includes('Atlas'),
        (await same.json()).revision,
        (await updated.json()).revision,
        prior.headers.get('Cache-Control'),
        (await prior.json()).data.outcome,
        (await current.json()).data.outcome,
        stale.status,
        late.status,
        successful.status,
        repeated.status,
        rows.length,
        result.created.name,
        invalid.status,
        (await app.request(url + '?revision=0')).status,
        (await app.request(sessions + '/unknown')).status,
      ],
      expected: [
        201,
        201,
        true,
        true,
        1,
        2,
        'private, no-store',
        data.outcome,
        changed.data.outcome,
        409,
        409,
        202,
        409,
        1,
        pressRelations.name,
        400,
        404,
        404,
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('agent mode blocks the management API and redirects bookmarked agent pages to the local profile', async () => {
  const { agents, rows } = fixture()
  await agents.create({ ...pressRelations, name: 'Atlas' })
  agents.identity = () => ({ name: 'Studio', role: 'Editor', key: '_self' })
  const app = createTestHttpApp(['/sample/time'], { agents })
  const base = 'http://localhost/agents'
  const post = (suffix: string) =>
    app.request(base + '/_api' + suffix, {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify(pressRelations),
    })
  const pages = await Promise.all(['', '/new', '/atlas'].map((suffix) => app.request(base + suffix)))
  assert({
    given: 'an agent with a mocked runtime that would otherwise accept creation and controls',
    should: 'refuse direct management requests and keep registrations unchanged',
    actual: [
      pages.every((r) => r.status === 302 && r.headers.get('location') === '/settings/me'),
      (await app.request(base + '/_api')).status,
      (await post('')).status,
      (await app.request(base + '/_api/ideas')).status,
      (await post('/prepare')).status,
      (await post('/guidance')).status,
      (await app.request(base + '/_api/builder/sessions')).status,
      (await post('/builder/sessions')).status,
      (await post('/dictation')).status,
      (await post('/dictation/names')).status,
      (await post('/atlas/start')).status,
      (await post('/atlas/stop')).status,
      (await app.request(base + '/_api/atlas', { method: 'DELETE' })).status,
      (await app.request(base + '/_api/atlas/portrait')).status,
      rows.map((a) => a.status),
    ],
    expected: [true, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 404, ['running']],
  })
})

test(
  {
    name: 'Deleting an agent from Profile requires confirmation and recovers from a failed attempt',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agents-delete-'))
    const { agents, rows } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(8000)
      let deletes = 0
      const reply = Promise.withResolvers<void>()
      const remove = agents.remove
      agents.remove = async (...args) => {
        if (++deletes === 1) throw new AgentError('Could not move Atlas to Trash. Check permissions and retry.')
        if (deletes === 3) await reply.promise
        return remove(...args)
      }
      const directory = 'http://127.0.0.1:' + address.port + '/agents'
      await page.goto(directory)
      const main = page.locator('.sky-agents')
      await main.getByRole('button', { name: /Atlas/ }).click()
      await main.getByRole('button', { name: 'Profile', exact: true }).click()
      await page.reload()
      const button = main.getByRole('button', { name: 'Delete agent' })
      await button.click()
      const modal = page.getByRole('dialog', { name: 'Delete Atlas?' })
      const confirm = modal.getByRole('button', { name: 'Move to Trash' })
      await modal.getByRole('button', { name: 'Cancel' }).click()
      await modal.waitFor({ state: 'hidden' })
      assert({
        given: 'a direct Profile reload and a cancelled deletion',
        should: 'leave the agent running without submitting a request',
        actual: [await page.title(), deletes, rows[0]?.status],
        expected: ['sky · Profile · Atlas · Agents', 0, 'running'],
      })
      await button.click()
      await confirm.click()
      await modal
        .getByRole('alert')
        .filter({ hasText: /Check permissions/ })
        .waitFor()
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')!).opacity === '1')
      await maybeScreenshot(page, 'agent-delete-retry.png')
      const start = performance.now()
      await confirm.click()
      const progress = page.getByRole('progressbar', { name: 'Deleting Atlas' })
      const status = page.getByRole('dialog').getByRole('status')
      await status.filter({ hasText: 'Shutting down the VM' }).waitFor()
      await page.keyboard.press('Escape')
      await status.filter({ hasText: 'Ending shared access' }).waitFor()
      const middle = await progress.getAttribute('aria-valuenow')
      await maybeScreenshot(page, 'agent-delete-progress.png')
      await status.filter({ hasText: 'Moving files to Trash' }).waitFor()
      await status.filter({ hasText: 'Moved to Trash' }).waitFor()
      const complete = await progress.getAttribute('aria-valuenow')
      await maybeScreenshot(page, 'agent-delete-complete.png')
      await main.getByText('Create your first agent').waitFor()
      assert({
        given: 'a quick successful reply and an Escape key press during deletion',
        should: 'show shutdown, sharing, Trash and confirmation over about three seconds',
        actual: [middle, complete, performance.now() - start >= 2900],
        expected: ['60', '100', true],
      })
      await page.waitForFunction(() => document.title === 'sky · Agents')
      await page.goBack()
      await main.getByText(/Agent not found/).waitFor()
      const title = await page.title()
      await page.goForward()
      await main.getByText('Create your first agent').waitFor()
      assert({
        given: 'a failed move, successful retry, then back and forward',
        should: 'refresh the directory, keep the title and avoid showing a deleted profile',
        actual: [deletes, rows.length, title, await page.title(), new URL(page.url()).pathname],
        expected: [2, 0, 'sky · Agents', 'sky · Agents', '/agents'],
      })
      await agents.create({ ...pressRelations, name: 'Atlas' })
      await agents.control('atlas', 'stop')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(directory + '/atlas')
      await button.click()
      await confirm.click()
      await status.filter({ hasText: 'Checking the workspace' }).waitFor()
      await status.filter({ hasText: 'Waiting for Sky to confirm' }).waitFor()
      assert({
        given: 'a stopped agent, reduced motion and a response taking longer than the animation',
        should: 'wait without animation or reporting success',
        actual: [
          await progress.getAttribute('aria-valuenow'),
          await progress
            .locator('circle')
            .first()
            .evaluate((el) =>
              getComputedStyle(el)
                .transitionDuration.split(',')
                .every((time) => time.trim() === '0s'),
            ),
          await progress
            .locator('svg')
            .first()
            .evaluate((el) => getComputedStyle(el).animationName),
          rows.length,
        ],
        expected: ['95', true, 'none', 1],
      })
      reply.resolve()
      await status.filter({ hasText: 'Moved to Trash' }).waitFor()
      await main.getByText('Create your first agent').waitFor()
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'The agent interview follows the answers, reviews one brief and opens the new agent in Chat',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agents-browser-'))
    const { agents, rows } = fixture()
    const time = path.join(root, 'time')
    const markdownStore = await MarkdownStore.build({ timeDirs: [time], peopleDirs: [], orgDirs: [] })
    markdownStore.set(
      path.join(time, '2031/W03/01-15/meetings/09-00_Atlas-Call.md'),
      '---\nsummary: Atlas Call\n---\n\nThe press release needs a source for the sample count. Review the contract.',
    )
    markdownStore.set(
      path.join(time, '2031/W03/01-16/meetings/09-00_Atlas-Update.md'),
      '---\nsummary: Atlas Update\n---\n\nWe discussed our next public announcement and reviewed readers’ feedback.',
    )
    const app = createTestHttpApp([time], {
      agents,
      markdownStore,
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1380, height: 920 } })
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = 'http://127.0.0.1:' + addr.port
      await page.goto(base + '/agents')
      const main = page.locator('.sky-agents')
      const warming = page.waitForResponse((r) => r.url().endsWith('/agents/_api/prepare'))
      await main.getByRole('button', { name: /New agent/ }).click()
      assert({
        given: 'opening the builder',
        should: 'start preparing the software without registering an agent',
        actual: [(await warming).status(), rows.length],
        expected: [202, 0],
      })
      const outcome = main.getByRole('textbox', { name: 'What would you like to hand off?' })
      const button = (name: string) => main.getByRole('button', { name, exact: true })
      const check = (name: string) => main.getByRole('checkbox', { name, exact: true })
      const next = button('Send')
      const routine = 'Every Friday, summarize my unread email.'
      const assignment = 'Draft a press release for this launch.'
      const single = 'Decide which stories to announce.'
      const sent: InterviewRequest[] = []
      const reply: InterviewReply = {
        destination: 'agent',
        reflection: 'You want someone to look after press relations and decide which stories are worth announcing.',
        question: 'Who should review a story before publication?',
        choices: ['Editorial', 'Communications'],
        multiple: true,
        progress: {
          settled: [{ label: 'Responsibility', detail: 'Choose stories and prepare announcements.' }],
          current: 'Reviewers',
          remaining: ['Escalation'],
        },
        brief: {
          name: 'Avery',
          role: 'Press relations',
          outcome: 'Earn trust with accurate announcements.',
          responsibilities: 'Choose stories worth announcing and prepare sourced drafts.',
          success: '- Published stories reach the right audience.\n- Claims can be traced to a source.',
          approach: 'Pause for review before any announcement.',
          personality: 'Write clearly in plain English.',
        },
      }
      const automationPosts: string[] = []
      page.on('request', (req) => {
        if (req.method() === 'POST' && req.url().includes('/automations/')) automationPosts.push(req.url())
      })
      let created: unknown
      page.on('request', (req) => {
        if (req.method() === 'POST' && req.url().endsWith('/agents/_api')) created = req.postDataJSON().setup
      })
      await page.route('**/agents/_api/atlas/chat', (route) =>
        route.fulfill({ json: { agent: 'atlas', protocol: 1, items: [], turns: [] } }),
      )
      await page.route('**/agents/_api/guidance', async (route) => {
        const input: InterviewRequest = route.request().postDataJSON()
        sent.push(input)
        if (input.description === 'Offline request')
          return route.fulfill({ status: 503, json: { message: 'Check the Fast model.' } })
        if (input.description === single) {
          const answered = input.exchanges.length > 0
          return route.fulfill({
            json: {
              ...reply,
              multiple: false,
              choices: answered ? [] : ['Only me', 'The whole team'],
              question: answered ? '' : reply.question,
              reflection: answered ? 'I have enough for a first draft.' : reply.reflection,
              progress: answered
                ? {
                    settled: [...reply.progress!.settled, { label: 'Reviewers', detail: input.exchanges[0]!.answer }],
                    current: '',
                    remaining: [],
                  }
                : reply.progress,
            },
          })
        }
        if (input.description === routine || input.description === assignment) {
          const recurring = input.description === routine
          return route.fulfill({
            json: {
              ...reply,
              destination: recurring ? 'automation' : 'chat',
              question: '',
              choices: [],
              reflection: recurring
                ? 'Your Sky can prepare this digest on a schedule.'
                : 'You can ask for this draft directly in Chat.',
            },
          })
        }
        if (input.finish || input.description === 'Complete description')
          return route.fulfill({
            json: {
              ...reply,
              question: '',
              choices: [],
              brief: {
                ...reply.brief,
                approach: input.exchanges.map((e) => e.answer).join(' ') || reply.brief.approach,
              },
            },
          })
        if (input.exchanges.length)
          return route.fulfill({
            json: {
              ...reply,
              reflection: 'Both teams will review each story.',
              question: 'When should a story be escalated?',
              choices: [],
              multiple: false,
              progress: {
                settled: [...reply.progress!.settled, { label: 'Reviewers', detail: input.exchanges[0]!.answer }],
                current: 'Escalation',
                remaining: [],
              },
            },
          })
        return route.fulfill({ json: reply })
      })
      await outcome.waitFor()
      await maybeScreenshot(page, 'agent-builder-first.png')
      await outcome.fill(routine)
      assert({
        given: 'typing in the new agent field',
        should: 'show only the prompt and wait to send anything',
        actual: [
          sent.length,
          await button('From my notebook').isVisible(),
          await button('Dictate description').isVisible(),
          await button('Continue dictating description').isVisible(),
        ],
        expected: [0, false, false, true],
      })
      await next.click()
      await button('Set up automation').waitFor()
      await maybeScreenshot(page, 'agent-builder-routine.png')
      await button('Set up automation').click()
      const description = page.getByRole('textbox', { name: 'Describe your automation' })
      await description.waitFor()
      assert({
        given: 'a routine',
        should: 'offer an editable unsent draft without including it in the URL',
        actual: [await page.title(), await description.inputValue(), page.url(), automationPosts, rows.length],
        expected: ['sky · New automation', routine, base + '/automations/new', [], 0],
      })
      await page.goBack()
      await button('Continue with agent').waitFor()
      await page.goForward()
      await description.waitFor()
      await page.goBack()
      await button('Back').click()
      await outcome.fill(assignment)
      await next.click()
      await button('Open in Chat').click()
      await page.locator('.sky-composer-shell [role=textbox]').filter({ hasText: assignment }).waitFor()
      await page.goBack()
      await button('Back').click()
      await outcome.fill('Offline request')
      await next.click()
      await button('Retry').waitFor()
      assert({
        given: 'the model fails on the first turn',
        should: 'retain the description and show the actionable error',
        actual: [await outcome.inputValue(), await main.getByText(/Check the Fast model/).isVisible()],
        expected: ['Offline request', true],
      })
      await button('Edit brief myself').click()
      await main.getByText('Offline request', { exact: true }).waitFor()
      await button('Back to interview').click()
      await outcome.fill(single)
      await outcome.press('Enter')
      const progress = main.getByRole('complementary', { name: 'Setup progress' })
      await progress.getByText('1 of 3').waitFor()
      await progress.getByText('Responsibility', { exact: true }).click()
      await progress.getByText('Choose stories and prepare announcements.').waitFor()
      const beforeChoice = sent.length
      await button('Only me').click()
      await button('Back to interview').waitFor()
      assert({
        given: 'one complete reply submitted with a single click',
        should: 'send it once, then replace the transcript, composer and progress with the editable brief',
        actual: [
          sent.length - beforeChoice,
          sent.at(-1),
          await main.locator('.sky-chat-transcript, .sky-composer-shell, .sky-plan-panel').count(),
        ],
        expected: [
          1,
          { description: single, exchanges: [{ question: reply.question, answer: 'Only me' }], finish: false },
          0,
        ],
      })
      await button('Back to interview').click()
      await progress.getByText('2 of 2').waitFor()
      await main.locator('.sky-bubble-text').filter({ hasText: 'Only me' }).waitFor()
      await button('Review now').click()
      await button('Back to interview').waitFor()
      assert({
        given: 'returning to a complete interview and reviewing it again',
        should: 'reuse the answers and proposal without another model request',
        actual: sent.length,
        expected: beforeChoice + 1,
      })
      await button('Back to interview').click()
      await main.getByRole('textbox', { name: 'Your answer' }).fill('Review the wording as well.')
      await next.click()
      await button('Back to interview').waitFor()
      assert({
        given: 'a correction after reviewing the agent',
        should: 'keep the full submitted exchange and include the new direction',
        actual: sent.at(-1)?.exchanges,
        expected: [
          { question: reply.question, answer: 'Only me' },
          { question: 'What would you like to change?', answer: 'Review the wording as well.' },
        ],
      })
      await button('Back to interview').click()
      await button('Change description').click()
      await outcome.fill('Complete description')
      await next.click()
      await main.getByRole('heading', { name: 'Meet Avery', exact: true }).waitFor()
      const finished = sent.length
      await page.goto(base + '/agents/new?step=0')
      await main.getByRole('heading', { name: 'Meet Avery', exact: true }).waitFor()
      await page.waitForURL('**/agents/new?step=review')
      assert({
        given: 'an old link to a question that the new brief no longer needs',
        should: 'show the finished brief without another model request',
        actual: sent.length,
        expected: finished,
      })
      await button('Back to interview').click()
      await button('Change description').click()
      await outcome.fill('Prepare a new brief directly')
      await button('Review now').click()
      await main.getByRole('heading', { name: 'Meet Avery', exact: true }).waitFor()
      assert({
        given: 'Review now on the first screen',
        should: 'skip the interview and request only the brief',
        actual: sent.at(-1),
        expected: { description: 'Prepare a new brief directly', exchanges: [], finish: true },
      })
      await button('Back to interview').click()
      await button('Change description').click()
      await outcome.fill('')
      await button('Need inspiration?').click()
      await button('From my notebook').click()
      await button('Why suggest Build our reputation in the press?').click()
      const evidence = page.getByRole('dialog')
      await evidence.getByText(/sample count/).waitFor()
      await evidence.getByRole('button', { name: 'Use this responsibility' }).click()
      const chosen = await outcome.inputValue()
      await next.click()
      await main.getByRole('heading', { name: reply.question }).waitFor()
      assert({
        given: 'a request based on notebook evidence',
        should: 'send only the chosen wording, without selecting any answers',
        actual: [sent.at(-1), await button('Editorial').getAttribute('aria-pressed'), await next.isDisabled()],
        expected: [{ description: chosen, exchanges: [], finish: false }, 'false', true],
      })
      await maybeScreenshot(page, 'agent-builder-clarify.png')
      await button('Editorial').click()
      await button('Communications').click()
      const notes = main.getByRole('textbox', { name: 'Your answer' })
      await notes.fill('Include the author.')
      await next.click()
      await main.getByRole('heading', { name: 'When should a story be escalated?' }).waitFor()
      await progress.getByText('2 of 3').waitFor()
      await maybeScreenshot(page, 'agent-builder-followup.png')
      await page.goBack()
      await button('Editorial').waitFor()
      assert({
        given: 'navigating back to a question',
        should: 'restore both answers and their qualification',
        actual: [
          await notes.inputValue(),
          await button('Editorial').getAttribute('aria-pressed'),
          await button('Communications').getAttribute('aria-pressed'),
        ],
        expected: ['Include the author.', 'true', 'true'],
      })
      await page.goForward()
      await button('Save & exit').click()
      const count = sent.length
      await button('Resume new agent').click()
      await notes.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await notes.waitFor()
      await maybeScreenshot(page, 'agent-builder-interview-mobile.png')
      await main.getByRole('button', { name: /Setup progress/ }).click()
      const panel = page.getByRole('dialog', { name: /Setup progress/ })
      await panel.getByText('Escalation', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert({
        given: 'a saved interview on a phone',
        should: 'restore an open question without spending another request',
        actual: [await page.title(), sent.length, await main.evaluate((e) => e.scrollWidth <= e.clientWidth)],
        expected: ['sky · Clarify Press relations · New agent', count, true],
      })
      await notes.fill('Escalate missing sources.')
      await button('Review now').click()
      await button('Suggest another name').waitFor()
      assert({
        given: 'an early review with details in the answer box',
        should: 'keep every answer and generate one editable proposal',
        actual: sent.at(-1),
        expected: {
          description: chosen,
          finish: true,
          exchanges: [
            { question: reply.question, answer: 'Editorial\nCommunications\nInclude the author.' },
            { question: 'When should a story be escalated?', answer: 'Escalate missing sources.' },
          ],
        },
      })
      await maybeScreenshot(page, 'agent-builder-review-mobile.png')
      const names = new Set<string | null>()
      for (let i = 0; i < 4; i++) {
        names.add(await main.locator('h1').textContent())
        await button('Suggest another name').click()
      }
      await button('Edit name and role').click()
      const name = main.getByRole('textbox', { name: 'Name', exact: true })
      await name.fill('Atlas')
      await button('Done').click()
      const beforeRevisit = sent.length
      await button('Back to interview').click()
      await button('Review now').click()
      await main.getByRole('heading', { name: 'Meet Atlas', exact: true }).waitFor()
      assert({
        given: 'returning to the conversation after editing the agent name',
        should: 'keep the manual change on review without sending anything',
        actual: [sent.length, await page.title()],
        expected: [beforeRevisit, 'sky · Meet Atlas · New agent'],
      })
      const portrait = check('Generate a profile photo')
      await portrait.waitFor()
      const create = button('Create Atlas')
      assert({
        given: 'a proposed identity',
        should: 'allow renaming and wait for approval of model sharing and portrait generation',
        actual: [
          names.size,
          await portrait.isChecked(),
          await check('I approve model sharing and portrait generation and any provider charges.').isChecked(),
          await create.isDisabled(),
          await main.evaluate((e) => e.scrollWidth <= e.clientWidth),
        ],
        expected: [4, true, false, true, true],
      })
      await portrait.uncheck()
      await main.locator('summary').filter({ hasText: 'Settings & access' }).click()
      const sharing = check('Use my AI connections')
      assert({
        given: 'a new agent with portrait generation turned off',
        should: 'keep model sharing selected by default and require approval for its charges',
        actual: [await sharing.isChecked(), await create.isDisabled()],
        expected: [true, true],
      })
      await sharing.uncheck()
      await check('Suggest new work').uncheck()
      await portrait.check()
      await page.setViewportSize({ width: 1380, height: 920 })
      await page.reload()
      await create.waitFor()
      assert({
        given: 'a direct load of the review',
        should: 'keep the chosen name and review title',
        actual: await page.title(),
        expected: 'sky · Meet Atlas · New agent',
      })
      await maybeScreenshot(page, 'agent-builder-review.png')
      const exporting = page.waitForEvent('download')
      await button('Download brief').click()
      const text = await readFile(await (await exporting).path(), 'utf8')
      assert({
        given: 'the downloaded proposal',
        should: 'include approved wording and omit private evidence',
        actual: [text.includes('Escalate missing sources.'), text.includes('sample count')],
        expected: [true, false],
      })
      await button('Edit what success looks like').click()
      const success = main.getByRole('textbox', { name: 'What success looks like' })
      await success.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.type(' Confirm the date.')
      await button('Done').click()
      await check('I approve portrait generation and any provider charges.').check()
      await create.click()
      await main.getByRole('button', { name: 'share a collection' }).waitFor()
      const generating = main.getByRole('img', { name: 'Generating Atlas’s profile photo' })
      await generating.waitFor()
      const animation = () => generating.evaluate((el) => getComputedStyle(el, '::after').animationName)
      const motion = await animation()
      await maybeScreenshot(page, 'agent-photo-pending.png')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert({
        given: 'a live chat while the profile photo is still generating',
        should: 'animate the initial unless reduced motion is requested and avoid an early failure warning',
        actual: [motion, await animation(), await main.getByText(/couldn’t generate the profile photo/).count()],
        expected: ['sky-portrait-spin', 'none', 0],
      })
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      rows[0]!.portraitPending = false
      rows[0]!.portraitVersion = 1
      await main.getByRole('button', { name: 'View and download Atlas’s photo' }).waitFor()
      assert({
        given: 'confirmed creation',
        should: 'request one portrait without enabling model access',
        actual: created,
        expected: { portrait: true },
      })
      const notebook = main.getByRole('link', { name: /Open notebook/ })
      await notebook.waitFor()
      assert({
        given: 'a revised success criterion',
        should: 'submit Markdown and open the created profile with a separate notebook',
        actual: [
          rows[0]?.success.includes('Confirm the date.'),
          rows[0]?.responsibilities.includes(waitForRequest),
          rows[0]?.outcome === reply.brief.outcome && !JSON.stringify(rows[0]).includes('sample count'),
          await page.title(),
          await notebook.getAttribute('href'),
        ],
        expected: [true, true, true, 'sky · Chat · Atlas · Agents', 'http://127.0.0.1:19001/'],
      })
      await main.getByRole('button', { name: 'Attach document', exact: true }).click()
      const update = main.getByRole('link', { name: 'Check for updates' })
      await update.waitFor()
      assert({
        given: 'an older agent with text-only chat',
        should: 'offer its update page before trying to read a document',
        actual: [
          await update.getAttribute('href'),
          await main.getByRole('textbox', { name: 'Message Atlas' }).isVisible(),
        ],
        expected: ['http://127.0.0.1:19001/settings/about', true],
      })
      await main.getByRole('button', { name: 'Agent actions' }).click()
      await page.getByRole('menuitem', { name: 'Stop agent' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Stop agent' }).click()
      await main.getByRole('button', { name: 'Start agent' }).click()
      await notebook.waitFor()
      await page.goBack()
      await outcome.waitFor()
      const back = await page.title()
      await outcome.fill('A fresh idea')
      await outcome.waitFor()
      await page.goForward()
      await notebook.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await notebook.waitFor()
      const checkPortrait = async () => {
        const avatar = main.getByRole('img', { name: 'AI agent' })
        await avatar.locator('img').evaluate((img) => (img as HTMLImageElement).decode())
        return avatar.evaluate((element) => {
          const photo = element.querySelector('img')!.getBoundingClientRect()
          const badge = element.querySelector('.sky-agent-portrait-badge')!
          const mark = badge.getBoundingClientRect()
          return [
            badge.textContent,
            Math.abs(mark.left + mark.right - photo.left - photo.right) < 1,
            mark.width > 0 && mark.top > photo.top + photo.height / 2 && mark.bottom < photo.bottom,
          ]
        })
      }
      const mobileProfile = await checkPortrait()
      await main.getByRole('button', { name: 'View and download Atlas’s photo' }).click()
      const dialog = page.getByRole('dialog', { name: 'Atlas’s photo' })
      const downloading = page.waitForEvent('download')
      await dialog.getByRole('link', { name: 'Download PNG' }).click()
      const photo = await downloading
      assert({
        given: 'a portrait opened from a phone-sized agent header',
        should: 'download the original registered PNG with a readable name',
        actual: [photo.suggestedFilename(), (await readFile(await photo.path())).toString('base64')],
        expected: ['Atlas-portrait.png', PNG_1X1_BASE64],
      })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert({
        given: 'back, forward and a narrow direct reload',
        should: 'retain the profile and the correct browser title',
        actual: [back, await page.title(), await main.evaluate((e) => e.scrollWidth <= e.clientWidth), errors],
        expected: ['sky · New agent', 'sky · Chat · Atlas · Agents', true, []],
      })
      await main.getByRole('button', { name: /All agents/ }).click()
      await page.setViewportSize({ width: 1380, height: 920 })
      assert({
        given: 'a saved portrait in the phone profile and desktop directory',
        should: 'keep one AI badge centered inside the bottom of each photo',
        actual: [mobileProfile, await checkPortrait()],
        expected: [
          ['AI', true, true],
          ['AI', true, true],
        ],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Only an agent notebook identifies itself in the sidebar and phone menu',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agent-identity-'))
    const config = path.join(root, 'config.jsonc')
    const agents = createAgentsHost({
      DIR_SKY_LOCAL: root,
      agentRoots: () => {
        throw new Error('This notebook has no managed agents')
      },
    })
    const reading = { date: '2026-01-01', time: '09:00', timezone: 'UTC' }
    const app = createTestHttpApp([path.join(root, 'time')], {
      agents,
      clock: {
        now: () => ({ calendarDay: true, notebook: reading, system: reading }),
        convert: async () => {
          throw new Error('No conversion requested')
        },
      },
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1320, height: 820 }, timezoneId: 'Asia/Tokyo' })
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = 'http://127.0.0.1:' + addr.port
      await writeFile(config, JSON.stringify({ headless: true }))
      await writeFile(path.join(root, 'portrait.png'), Buffer.from(PNG_1X1_BASE64, 'base64'))
      await page.goto(base + '/clock')
      const side = page.locator('.sky-side')
      await side.locator('.sky-ambient').waitFor()
      assert({
        given: 'a headless personal notebook, even with an image in local storage',
        should: 'keep the normal brand and clock and withhold the agent portrait',
        actual: [
          await side.locator('.sky-agent-header').count(),
          await side.getByRole('button', { name: 'Agents', exact: true }).count(),
          (await page.request.get(base + '/agents/_api/_self/portrait')).status(),
        ],
        expected: [0, 1, 404],
      })
      const role = 'Public relations & "editorial" <team>'
      await writeFile(
        config,
        JSON.stringify({ headless: true, agent: { name: 'Atlas', role, extra: 'hidden-setting' } }),
      )
      await page.reload()
      const profile = side.locator('.sky-agent-identity')
      await profile.locator('img').evaluate((img) => (img as HTMLImageElement).decode())
      await side.getByText('Your time').waitFor()
      assert({
        given: 'a configured identity and a browser in a different time zone',
        should: 'show a local portrait and separate clock access beside Today without leaking other settings',
        actual: [
          await profile.locator('strong').textContent(),
          await profile.locator('small').textContent(),
          await profile.locator('.sky-agent-portrait-badge').textContent(),
          await side.locator('.sky-agent-today .sky-agent-clock').isVisible(),
          await side.locator('.sky-brand').getAttribute('href'),
          await side.getByRole('button', { name: 'Agents', exact: true }).count(),
          (await page.content()).includes('hidden-setting'),
        ],
        expected: ['Atlas', role, 'AI', true, '/settings/about', 0, false],
      })
      await profile.click()
      await page.waitForFunction(() => document.title === 'sky · About me')
      assert({
        given: 'an agent viewing its own profile',
        should: 'offer the local photo without accessing a host registration',
        actual: await page.getByRole('link', { name: 'Download photo' }).getAttribute('href'),
        expected: '/agents/_api/_self/portrait?v=' + agents.identity()?.portraitVersion,
      })
      await side.locator('.sky-agent-clock').click()
      await page.waitForFunction(() => document.title === 'sky · Clock')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · About me')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Clock')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: /More · Atlas/ }).click()
      const menu = page.getByRole('dialog', { name: 'More' })
      await menu.locator('.sky-agent-identity').waitFor()
      assert({
        given: 'the phone menu after navigating to About me and back to Clock',
        should: 'show the same badged identity and a working clock destination',
        actual: [
          await menu.locator('.sky-agent-identity strong').textContent(),
          await page.locator('.sky-bar .sky-agent-portrait-badge').textContent(),
          await menu.locator('.sky-agent-clock').isVisible(),
          await menu.getByText('Agents', { exact: true }).count(),
          await page.title(),
          errors,
        ],
        expected: ['Atlas', 'AI', true, 0, 'sky · Clock', []],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test('Only the owner can change shared model access for an agent', async () => {
  const { agents } = fixture()
  const grant = { enabled: true, dailyRequests: 12, dailyImages: 1 }
  const route = 'http://localhost/agents/_api/atlas/inference'
  const seen: unknown[] = []
  agents.inference = {
    disconnect: () => {},
    start: () => () => {},
    prepareChat: async () => {},
    async settings(key, update) {
      if (update) seen.push({ key, ...update })
      return { ...grant, connected: true, usage: { day: '2026-01-01', requests: 0, images: 0, models: {} } }
    },
  }
  const app = createTestHttpApp(['/sample/time'], { agents })
  const send = (body: unknown, origin = 'http://localhost') =>
    app.request(route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const foreign = await send(grant, 'https://example.org')
  const extra = await send({ ...grant, url: 'https://example.org' })
  const outOfRange = await send({ ...grant, dailyImages: -1 })
  const owner = await send(grant)
  agents.identity = () => ({ name: 'Atlas', role: 'Editor', key: '_self' })
  const guest = await send(grant)
  assert({
    given: 'cross-origin, destination override, invalid limit, owner and nested agent attempts',
    should: 'accept only the explicit local grant',
    actual: [foreign.status, extra.status, outOfRange.status, owner.status, guest.status, seen],
    expected: [403, 400, 400, 200, 404, [{ key: 'atlas', ...grant }]],
  })
})
