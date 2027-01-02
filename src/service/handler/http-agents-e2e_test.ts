import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { serve } from '@hono/node-server'
import { calendarGrants } from '#lib/agents/calendars.ts'
import { readOnly, type LinkedFolder } from '#lib/agents/folders/protocol.ts'
import { AgentError, createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import * as codexLogin from '#lib/agents/inference/codexLogin.ts'
import type { InterviewReply, InterviewRequest } from '#lib/agents/interview.ts'
import { addAgentLesson, applyAgentLessonCommand, readAgentLessonsDocument } from '#lib/agents/lessons.ts'
import { plans } from '#lib/agents/resources.ts'
import type { SoftwareReport } from '#lib/agents/software/policy.ts'
import { agentKey, pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import type { CalendarDirectory } from '#lib/calendar/protocol.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { blank } from '../../web/client/agents/builder/brief.ts'
import { createReloadGate, RELOAD_EXIT_CODE } from '../reload.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot, PNG_1X1_BASE64 } from './httpWysiwygE2eTestHelpers.ts'

function fixture() {
  const rows: AgentSummary[] = []
  const photos = new Map<string, Buffer<ArrayBuffer>>()
  const agents: AgentsHost = {
    prepare: async () => {},
    keepRunning: async () => {},
    requireOwner: () => {},
    identity: () => undefined,
    assignmentPort: async () => {
      throw new Error('No guest in this fixture')
    },
    async portrait(key) {
      if (photos.has(key)) return photos.get(key)!
      return rows.some((a) => a.key === key) ? Buffer.from(PNG_1X1_BASE64, 'base64') : null
    },
    async list() {
      return { agents: rows, available: true, timezone: 'UTC' }
    },
    async create(brief, setup, photo) {
      const key = agentKey(brief.name)
      if (photo) photos.set(key, Buffer.from(photo))
      rows.push({
        ...brief,
        ...(setup?.harness && { harness: setup.harness }),
        key,
        registration: key,
        ...(photo && { portraitVersion: 1 }),
        ...(setup?.portrait && { portraitRequested: true, portraitPending: true }),
        timezone: 'UTC',
        port: 19001,
        status: 'running',
        message: 'Ready',
      })
      return { key, waitForSetup: async () => {} }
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
  const badIdentity = await app.request('http://localhost/agents/_api/identity', {
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: JSON.stringify({
      role: 'Writer',
      outcome: 'Publish essays',
      personality: 'Direct',
      subject: 'man',
      previous: [],
      folders: [],
    }),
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
      badIdentity.status,
      sharing.status,
      await names.json(),
      ok.status,
      rows.length,
    ],
    expected: [403, 400, 400, 400, 400, 400, 400, 409, { text: 'Atlas' }, 202, 1],
  })
})

test('an agent restart accepts only the confirmed registration and saved revision', async () => {
  const { agents } = fixture()
  const calls: unknown[] = []
  agents.control = async (...args) => {
    calls.push(args)
  }
  const app = createTestHttpApp(['/sample/time'], { agents })
  const restart = async (input: unknown) =>
    (
      await app.request('http://localhost/agents/_api/atlas/restart', {
        method: 'POST',
        headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify(input),
      })
    ).status
  const version = { registration: 'atlas', revision: 1 }
  assert({
    given: 'an empty request, a machine override and the confirmation for a saved profile',
    should: 'only restart with the saved configuration',
    actual: [
      await restart({}),
      await restart({ ...version, resources: plans.Developer.machine }),
      await restart(version),
      calls,
    ],
    expected: [400, 400, 202, [['atlas', 'restart', version]]],
  })
})

test('a pending restart waits for agent creation after the HTTP response', async () => {
  const { agents } = fixture()
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const exit = Promise.withResolvers<number>()
  const gate = createReloadGate({
    root: '/nowhere',
    watch: false,
    graceMs: 5,
    log: { info() {}, warn() {} },
    exit: exit.resolve,
  })
  const app = createTestHttpApp(['/sample/time'], { agents })
  const post = (name: string) =>
    app.request('http://localhost/agents/_api', {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ ...pressRelations, name }),
    })
  agents.create = async ({ name }) => {
    if (name === 'Duplicate') throw new AgentError('Already registered.')
    const task = name === 'Atlas' ? first : second
    return { key: agentKey(name), waitForSetup: () => task.promise }
  }
  try {
    const rejected = await post('Duplicate')
    const accepted = await post('Atlas')
    await post('Studio')
    gate.request('source changed')
    const both = gate.status().holding
    first.resolve()
    await new Promise((resolve) => setTimeout(resolve, 25))
    const remaining = gate.status().holding
    second.reject(new Error('Setup stopped'))
    const code = await exit.promise
    assert({
      given: 'a rejected request and two accepted creations, one finishing and one failing without any page polling',
      should: 'return the key immediately and allow the restart only after the last setup settles',
      actual: [rejected.status, accepted.status, await accepted.json(), both, remaining, gate.status().holding, code],
      expected: [
        409,
        202,
        { key: 'atlas' },
        ['agent creation', 'agent creation'],
        ['agent creation'],
        [],
        RELOAD_EXIT_CODE,
      ],
    })
  } finally {
    gate.close()
    first.resolve()
    second.resolve()
  }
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
      codingModel: 'default-openrouter-deepseek-v3.2',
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
    const savedDraft = await current.json()
    const transcript = await prior.json()
    assert({
      given: 'an agent setup saved with a retired coding preset',
      should: 'show the replacement when resuming while keeping the original transcript intact',
      actual: [savedDraft.data.codingModel, transcript.data.codingModel],
      expected: ['default-openrouter-deepseek-v4.1-flash-1214', data.codingModel],
    })
    const stale = await send(url, { ...original, revision }, 'PUT')
    const create = (v: number) => send(base, { ...pressRelations, session: { id, revision: v } })
    const late = await create(1)
    const successful = await create(2)
    const repeated = await create(2)
    const result = await (await app.request(url)).json()
    const completed = await send(url, { revision: result.revision }, 'DELETE')
    const list = await (await app.request(sessions)).json()
    assert({
      given: 'a finished setup and another draft with the same original description',
      should: 'list only the draft and protect the completed transcript even at its latest revision',
      actual: [list.sessions.length, list.sessions[0]?.id, completed.status, (await app.request(url)).status],
      expected: [1, other.id, 409, 200],
    })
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
        transcript.data.outcome,
        savedDraft.data.outcome,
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

test('setup photos belong to the saved revision and cannot be replaced by a stale tab', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-setup-photos-'))
  try {
    const { agents, rows } = fixture()
    const app = createTestHttpApp([path.join(root, 'time')], { agents, userDataDir: root })
    const base = 'http://localhost/agents/_api'
    const sessions = base + '/builder/sessions'
    const send = (url: string, input: unknown, method = 'POST') =>
      app.request(url, {
        method,
        headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify(input),
      })
    const data = { ...blank(), shared: false, outcome: 'Prepare a weekly brief.' }
    const { id } = await (await send(sessions, { data, step: 'review' })).json()
    const url = sessions + '/' + id
    const png = Buffer.from(PNG_1X1_BASE64, 'base64')
    const upload = (body: Buffer<ArrayBuffer>, revision: number) =>
      app.request(url + '/photo?revision=' + revision, {
        method: 'POST',
        headers: { origin: 'http://localhost', 'content-type': 'image/png' },
        body,
      })
    const bad = await upload(Buffer.from('broken'), 1)
    const saved = await upload(png, 1)
    const stale = await upload(png, 1)
    const forged = await send(url, { data: { ...data, photoRevision: 1 }, revision: 2, step: 'review' }, 'PUT')
    const preview = await app.request(url + '/photo/2')
    const draft = await (await app.request(url)).json()
    assert({
      given: 'a valid upload between a broken image and two outdated edits',
      should: 'save just the reference, preserve the image, and keep previews private',
      actual: [
        bad.status,
        saved.status,
        stale.status,
        forged.status,
        draft.revision,
        draft.data.photoRevision,
        JSON.stringify(draft).includes(PNG_1X1_BASE64),
        (await app.request(url + '/photo/1')).status,
        preview.headers.get('cache-control'),
        Buffer.from(await preview.arrayBuffer()).equals(png),
      ],
      expected: [400, 201, 409, 409, 2, 2, false, 404, 'private, no-store', true],
    })
    await writeFile(path.join(root, 'state/ai/agent-builder', id, '2.png'), 'corrupt')
    const failed = await send(base, { ...pressRelations, session: { id, revision: 2 }, setup: { portrait: true } })
    assert({
      given: 'a saved photo that can no longer be read',
      should: 'keep the setup editable and explain how to proceed before creating any agent',
      actual: [
        failed.status,
        (await failed.json()).message.includes('Upload it again'),
        rows.length,
        (await upload(png, 2)).status,
      ],
      expected: [409, true, 0, 201],
    })
    const unconfirmed = await send(url, {}, 'DELETE')
    const outdated = await send(url, { revision: 2 }, 'DELETE')
    const latest = await (await app.request(url)).json()
    const removed = await send(url, { revision: latest.revision }, 'DELETE')
    const trash = path.join(root, '.trash', id)
    assert({
      given: 'a draft with multiple photos and a deletion request from a stale tab',
      should: 'move the whole folder to Trash only after confirming the latest revision and prevent stale saves',
      actual: [
        unconfirmed.status,
        outdated.status,
        removed.status,
        (await readdir(trash)).sort(),
        (await readFile(path.join(trash, '3.png'))).equals(png),
        (await app.request(url + '?revision=1')).status,
        (await send(url, { revision: latest.revision, data, step: 'review' }, 'PUT')).status,
        await (await app.request(sessions)).json(),
      ],
      expected: [
        400,
        409,
        200,
        ['1.json', '2.json', '2.png', '3.json', '3.png'],
        true,
        404,
        404,
        { sessions: [], unreadable: 0 },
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
  const pages = await Promise.all(
    [
      '',
      '/new',
      '/new/setup-1',
      '/atlas',
      '/atlas/work',
      '/atlas/work/sample-1',
      '/atlas/activity',
      '/atlas/profile',
      '/atlas/settings',
      '/atlas/settings/accounts',
    ].map((suffix) => app.request(base + suffix)),
  )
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
      (await post('/builder/sessions/example/photo')).status,
      (await app.request(base + '/_api/builder/sessions/example/photo/2')).status,
      (await post('/dictation')).status,
      (await post('/dictation/names')).status,
      (
        await Promise.all([
          ...['profile', 'preview', 'repositories', 'restart', 'folders', 'calendars'].map((path) =>
            post('/atlas/' + path),
          ),
          post('/folders/pick'),
          post('/identity'),
          app.request(base + '/_api/builder/sessions/example', { method: 'DELETE' }),
          app.request(base + '/_api/atlas/folders'),
          app.request(base + '/_api/atlas/calendars'),
        ])
      ).every((response) => response.status === 403),
      (await app.request(base + '/_api/atlas/usage')).status,
      (await post('/atlas/start')).status,
      (await post('/atlas/stop')).status,
      (await app.request(base + '/_api/atlas', { method: 'DELETE' })).status,
      (await app.request(base + '/_api/atlas/portrait')).status,
      (await app.request(base + '/_api/unknown')).status,
      (await app.request(base + '/_api/unknown')).headers.get('content-type')?.includes('application/json'),
      rows.map((a) => a.status),
    ],
    expected: [
      true,
      403,
      403,
      403,
      403,
      403,
      403,
      403,
      403,
      403,
      403,
      403,
      true,
      403,
      403,
      403,
      403,
      404,
      404,
      true,
      ['running'],
    ],
  })
})

test(
  {
    name: 'Edit a profile and restart with Heavy Coding without losing the agent URL or browser title',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 45000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-profile-'))
    const { agents, rows } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    const row = rows[0]!
    row.actual = plans.Standard.machine
    const controls: unknown[] = []
    agents.control = async (key, action, version) => {
      controls.push([key, action, version])
      row.status = 'restarting'
      row.actual = undefined
      row.message = 'Applying virtual machine resources'
    }
    let uploaded = false
    const id = '2025-03-15_123456_Example-Atlas'
    const digest = 'a'.repeat(64)
    const branch = 'sky/test'
    const actions: string[] = []
    const example = { files: 150, bytes: 4500000, types: ['jpg'] }
    let links: LinkedFolder[] = []
    const lessonsBase = path.join(root, 'agent-lessons-home')
    await mkdir(lessonsBase, { recursive: true })
    await addAgentLesson(lessonsBase, {
      lesson: 'Always keep summaries concise.',
      sourceAssignmentId: 'atlas-1',
      now: '2026-01-13 09:00',
    })
    const directory: CalendarDirectory = {
      calendars: [
        {
          id: 'a'.repeat(32),
          calendarId: 'b'.repeat(32),
          provider: 'Google',
          account: 'jane@example.com',
          name: 'Travel',
          access: 'details',
          primary: true,
          role: 'owner',
          timezone: 'UTC',
          color: '#117799',
        },
        {
          id: 'c'.repeat(32),
          calendarId: 'b'.repeat(32),
          provider: 'Google',
          account: 'sam@example.com',
          name: 'Travel',
          access: 'availability',
          primary: false,
          role: 'freeBusyReader',
          timezone: 'UTC',
        },
      ],
      warnings: [],
    }
    agents.workspace = {
      async calendars(key, edit) {
        if (key !== row.key) throw new AgentError('Wrong agent')
        return {
          ...directory,
          registration: row.registration,
          grants: await calendarGrants(root, row.registration, directory, edit),
        }
      },
      reportPhoto: async () => undefined,
      async lessons(key, command) {
        if (key !== row.key) throw new AgentError('Wrong agent')
        if (!command) return readAgentLessonsDocument(lessonsBase)
        if (command.registration !== row.registration) throw new AgentError('Wrong registration')
        return applyAgentLessonCommand(lessonsBase, command, '2026-01-13 09:05')
      },
      async pickFolder() {
        return {
          id: 'c87d2cb1-3292-42de-823c-db92920e6d7d',
          name: 'Samples',
          access: readOnly,
          preview: { top: example, all: example },
        }
      },
      async folders(key, input) {
        if (input && (input.registration !== row.registration || key !== row.key))
          throw new AgentError('Wrong registration')
        if (input?.action === 'link')
          links = [
            {
              ...input.selection,
              version: 'f81b4e09-6ff5-43be-b25c-06dbe9a8c8d1',
              location: '/example/Samples',
              suspended: false,
            },
          ]
        if (input?.action === 'suspend') links[0].suspended = input.suspended
        if (input?.action === 'revoke') links = []
        return links
      },
      async repositories(key, input) {
        if (input && (input.registration !== row.registration || key !== row.key))
          throw new AgentError('Wrong registration')
        if (input) actions.push(input.action)
        const repo = { id, name: 'example/atlas', base: 'b'.repeat(40), branch: 'main', sent: {} }
        if (input?.action === 'review') return { entries: [repo], review: { id, diff: '+Example', digest, branch } }
        if (input?.action === 'publish') {
          if (input.review !== digest || input.title !== 'Add an example') throw new AgentError('Wrong approval')
          return { entries: [{ ...repo, sent: { [digest]: { branch, number: 17 } } }] }
        }
        return { entries: actions.includes('connect') ? [repo] : [] }
      },
      async sample() {
        return { cpu: 68, usedMiB: 2048, diskUsedGiB: 3, diskTotalGiB: 8 }
      },
      async preview() {
        return PNG_1X1_BASE64
      },
      async edit(key, input) {
        if (input.registration !== row.registration || key !== row.key || input.revision !== (row.revision ?? 0))
          throw new AgentError('Wrong registration')
        if (input.action === 'workPolicy') row.workPolicy = input.workPolicy
        else if (input.action === 'harness') row.harness = input.harness
        else if (input.action === 'resources') row.plan = input.plan
        else {
          row.name = input.name
          row.role = input.role
          uploaded = !!input.photo
          row.portraitVersion = uploaded ? 1 : undefined
        }
        row.revision = input.revision + 1
        return { pending: false }
      },
    }
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1240, height: 960 } })
      await page.addInitScript(() => localStorage.setItem('mantine-color-scheme-value', 'dark'))
      page.setDefaultTimeout(8000)
      const url = 'http://127.0.0.1:' + address.port + '/agents/atlas/profile'
      await page.goto(url)
      await page.waitForFunction(() => location.pathname === '/agents/atlas/settings')
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.getByText(/68% CPU/).waitFor()
      const initial = await page.title()
      await page.getByRole('link', { name: /Identity & Brief/ }).click()
      await button('Edit profile').click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Display name').fill('Nova')
      await dialog.getByLabel('Role', { exact: true }).fill('Developer')
      await dialog
        .locator('input[type=file]')
        .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(PNG_1X1_BASE64, 'base64') })
      await button('Remove photo').waitFor()
      await maybeScreenshot(page, 'edit-identity.png')
      await button('Save profile').click()
      await page.getByRole('heading', { name: 'Nova', exact: true }).waitFor()
      await button('Review settings').click()
      const executionToggle = await page.getByLabel('Carry out assignments with granted tools').count()
      await page.getByLabel('Approve the approach before work starts').check()
      await button('Save these settings').click()
      await page.getByText(/Confirm approach · Finish after verification/).waitFor()
      assert({
        given: 'the owner asks to approve new work',
        should: 'save those choices while leaving checkout subject to review',
        actual: [executionToggle, row.workPolicy?.checkFirst, row.workPolicy?.automaticCheckout],
        expected: [0, true, false],
      })
      const lessonsBlock = page.locator('[aria-label="Lessons Learned"]')
      await lessonsBlock.getByText('Always keep summaries concise.').waitFor()
      await lessonsBlock.getByRole('button', { name: 'Edit', exact: true }).click()
      await lessonsBlock.getByLabel('Edit lesson').fill('Always lead with three bullets.')
      await lessonsBlock.getByRole('button', { name: 'Save', exact: true }).click()
      await lessonsBlock.getByText('Always lead with three bullets.').waitFor()
      await lessonsBlock.getByRole('button', { name: 'Retire', exact: true }).click()
      await lessonsBlock.getByText('Retired', { exact: true }).waitFor()
      await lessonsBlock.getByRole('button', { name: 'Restore', exact: true }).click()
      await lessonsBlock.getByRole('button', { name: 'Retire', exact: true }).waitFor()
      await lessonsBlock.getByRole('button', { name: 'Add lesson', exact: true }).click()
      await lessonsBlock.getByLabel('New preference').fill('Prefer tables for price comparisons.')
      await lessonsBlock.getByRole('button', { name: 'Save lesson', exact: true }).click()
      await lessonsBlock.getByText('Prefer tables for price comparisons.').waitFor()
      const persistedLessons = (await readAgentLessonsDocument(lessonsBase)).lessons
      assert({
        given: 'owner view, edit, retire, restore, and add actions in Settings -> Identity & Brief -> Lessons Learned',
        should: 'persist every lesson change cleanly to me/lessons.md',
        actual: persistedLessons.map((entry) => [entry.lesson, entry.active]),
        expected: [
          ['Always lead with three bullets.', true],
          ['Prefer tables for price comparisons.', true],
        ],
      })
      await page.getByRole('link', { name: /All Settings/ }).click()
      await page.route('**/agents/_api/atlas/inference', (route) =>
        route.fulfill({
          json: {
            enabled: false,
            connected: false,
            usage: { requests: 0, images: 0, models: {} },
            ...(row.harness === 'codex' && {
              codexConnected: true,
              codexSetup: { state: 'ready', label: 'GPT 6.3 Astra · High' },
            }),
          },
        }),
      )
      await page.getByRole('link', { name: /AI & Shared Models/ }).click()
      const harness = page.getByRole('combobox', { name: 'Terminal agent in the VM', exact: true })
      await harness.click()
      await page.getByRole('option', { name: /Codex/ }).click()
      await page.route('**/agents/_api/codex/login-status', (route) => route.fulfill({ json: { signedIn: true } }))
      let logins = 0
      await page.route('**/agents/_api/codex/connect', (route) =>
        route.fulfill({
          contentType: 'application/x-ndjson',
          body:
            ++logins === 1
              ? '{"step":"authorizing"}\n{"step":"failed","message":"ChatGPT sign-in did not finish."}\n'
              : '{"step":"checking"}\n{"step":"ready"}\n',
        }),
      )
      await button('Connect Codex').click()
      await page.getByText('ChatGPT sign-in did not finish.').waitFor()
      assert({
        given: 'an incomplete sign-in',
        should: 'leave the profile untouched and keep the selection for retry',
        actual: [row.harness, await button('Connect Codex').isEnabled()],
        expected: [undefined, true],
      })
      await button('Connect Codex').click()
      await page.getByText('Connected · GPT 6.3 Astra · High').waitFor()
      const link = page.getByRole('link', { name: /Choose coding model/ })
      await link.waitFor()
      assert({
        given: 'the owner enables Codex',
        should: 'link to the independent guest task',
        actual: [
          row.harness,
          (await link.getAttribute('href'))?.endsWith('/settings/ai/models/tasks/agent-codex'),
          logins,
        ],
        expected: ['codex', true, 2],
      })
      await page.reload()
      await harness.click()
      await page.getByRole('option', { name: 'Pi', exact: true }).click()
      await button('Switch to Pi').click()
      await link.waitFor()
      assert({
        given: 'the owner switches back after a reload',
        should: 'restore the original coding task',
        actual: [row.harness, (await link.getAttribute('href'))?.endsWith('/settings/ai/models/tasks/agent-coding')],
        expected: ['pi', true],
      })
      await page.getByRole('link', { name: /All Settings/ }).click()
      await page.getByRole('link', { name: /Machine & Work Limits/ }).click()
      await page.getByRole('button', { name: /Heavy Coding/ }).click()
      const restart = button('Restart agent')
      const unsaved = await restart.isDisabled()
      await maybeScreenshot(page, 'heavy-coding.png')
      await button('Save machine settings').click()
      const nextStart = page.getByText('Applies on next start', { exact: true })
      await nextStart.waitFor()
      await page.getByText('2.0 / 4 GiB').waitFor()
      await maybeScreenshot(page, 'restart-size.png', { animations: 'disabled' })
      await restart.click()
      await dialog.getByText(/Running work will be interrupted/).waitFor()
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')!).opacity === '1')
      await maybeScreenshot(dialog, 'restart-confirm.png')
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await dialog.waitFor({ state: 'detached' })
      assert({
        given: 'unsaved limits, a saved size and a canceled restart',
        should: 'only offer restart once saved and leave the running machine alone until confirmation',
        actual: [unsaved, controls, row.status, row.actual],
        expected: [true, [], 'running', plans.Standard.machine],
      })
      await page.setViewportSize({ width: 390, height: 844 })
      await maybeScreenshot(page, 'restart-size-phone.png')
      const machineFits = await page.locator('.sky-agents').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      await restart.click()
      await dialog.getByRole('button', { name: 'Restart agent' }).click()
      await page.getByText('Restarting', { exact: true }).waitFor()
      const locked = await page.getByRole('button', { name: /Heavy Coding/ }).isDisabled()
      row.actual = row.plan?.machine
      row.status = 'running'
      row.message = 'Ready'
      await page.getByText('2.0 / 16 GiB').waitFor()
      assert({
        given: 'confirmation for the edited profile followed by the host reporting the new size',
        should: 'send one restart, show progress and resume live usage on the same screen',
        actual: [controls, locked, machineFits, await nextStart.count(), await page.title()],
        expected: [
          [['atlas', 'restart', { registration: 'atlas', revision: 5 }]],
          true,
          true,
          0,
          'sky · Machine & Work Limits · Nova · Agents',
        ],
      })
      await page.getByRole('link', { name: /All Settings/ }).click()
      await button('Agent actions').click()
      await page.getByRole('menuitem', { name: 'Restart agent' }).click()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await dialog.waitFor({ state: 'detached' })
      await maybeScreenshot(page, 'profile-phone.png')
      await page.getByRole('link', { name: /Resources/ }).click()
      const access = page.getByLabel('Travel access through jane@example.com')
      const shared = page.getByLabel('Travel access through sam@example.com')
      assert({
        given: 'an owned and a busy-only copy of a shared calendar',
        should: 'start with both off and only offer permitted levels on each account',
        actual: [
          await access.inputValue(),
          await shared.inputValue(),
          await shared.locator('option').allTextContents(),
        ],
        expected: ['off', 'off', ['Off', 'Availability']],
      })
      await access.selectOption('details')
      await page.getByText('Saved access to Travel.').waitFor()
      await button('Link folder').click()
      await dialog.getByText(/150 files · JPG/).waitFor()
      await dialog.getByLabel('Folder name').fill('Catalog')
      await dialog.getByLabel('Include subfolders').check()
      await maybeScreenshot(page, 'linked-folder.png')
      await dialog.getByRole('button', { name: 'Link folder' }).click()
      await dialog.waitFor({ state: 'detached' })
      const folders = page.getByRole('region', { name: 'Linked Folders' })
      await folders.getByText('Catalog').waitFor()
      await page.goto(new URL('/agents/atlas/settings/knowledge', url).href)
      await page.waitForFunction(() => location.pathname === '/agents/atlas/settings/resources')
      await page.reload()
      await folders.getByText('Catalog').waitFor()
      assert({
        given: 'a saved grant and a page reload',
        should: 'retain the choice only on the selected account',
        actual: [await access.inputValue(), await shared.inputValue()],
        expected: ['details', 'off'],
      })
      await access.selectOption('off')
      await page.getByText('Removed access to Travel.').waitFor()
      assert({
        given: 'a bookmarked Knowledge page and a direct reload',
        should: 'reopen Resources with the linked folder and current title',
        actual: await page.title(),
        expected: 'sky · Resources · Nova · Agents',
      })
      await folders.getByRole('button', { name: 'Manage' }).click()
      await dialog.getByRole('button', { name: 'Suspend' }).click()
      await folders.getByText('Suspended').waitFor()
      assert({
        given: 'a folder preview and a granted link',
        should: 'save the name and scope with read-only defaults, then suspend without unlinking',
        actual: links.map((link) => [link.name, link.access, link.suspended]),
        expected: [['Catalog', { ...readOnly, subfolders: true }, true]],
      })
      await folders.getByRole('button', { name: 'Manage' }).click()
      await dialog.getByRole('button', { name: 'Unlink' }).click()
      await dialog.getByRole('button', { name: 'Unlink folder' }).click()
      await dialog.waitFor({ state: 'detached' })
      await button('＋ Connect repository').click()
      await dialog.getByLabel('GitHub repository').fill('example/atlas')
      await button('Share a copy').click()
      await button('Review diff').waitFor()
      const fits = await page.locator('.sky-agents').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      await page.getByRole('link', { name: 'Work', exact: true }).click()
      await page.waitForFunction(() => document.title.includes('Work · Nova'))
      await button('Review diff').click()
      await dialog.getByText('+Example').waitFor()
      await dialog.getByLabel('Pull request title').fill('Add an example')
      const publish = button('Publish draft pull request')
      const needsApproval = await publish.isDisabled()
      await dialog.getByRole('checkbox').check()
      await button('Close').last().click()
      await dialog.waitFor({ state: 'detached' })
      await button('Review diff').click()
      const reset = !(await dialog.getByRole('checkbox').isChecked())
      await dialog.getByLabel('Pull request title').fill('Add an example')
      await dialog.getByRole('checkbox').check()
      await publish.click()
      await page.getByRole('link', { name: /Draft pull request #17/ }).waitFor()
      assert({
        given: 'a repository connected from Settings, then reviewed twice from Work',
        should: 'require fresh approval and only publish once',
        actual: [needsApproval, reset, actions],
        expected: [true, true, ['connect', 'review', 'review', 'publish']],
      })
      await page.goBack()
      await page.waitForFunction(() => document.title.includes('Resources · Nova'))
      const after = await page.title()
      await page.goForward()
      await page.waitForFunction(() => document.title.includes('Work · Nova'))
      assert({
        given: 'a direct visit, profile edits, live statistics and back/forward navigation',
        should: 'preserve identity and settings and show the edited name on every tab',
        actual: [
          initial,
          after,
          await page.title(),
          row.key,
          uploaded,
          row.plan?.machine.cpus,
          row.plan?.work.missions,
          fits,
        ],
        expected: [
          'sky · Settings · Atlas · Agents',
          'sky · Resources · Nova · Agents',
          'sky · Work · Nova · Agents',
          'atlas',
          true,
          8,
          20,
          true,
        ],
      })
      let offline = false
      await page.route('**/settings/_api/settings', (route) =>
        route.fulfill({ json: { theme: 'light', textSize: 'default', experimental: {} } }),
      )
      await page.route('**/settings/_api/connections/calendars', (route) =>
        offline ? route.fulfill({ status: 503 }) : route.fulfill({ json: directory }),
      )
      await page.goto(new URL('/settings/connections/calendars', url).href)
      await page.getByText('Also connected through sam@example.com').waitFor()
      const title = await page.title()
      await page.goBack()
      await page.waitForFunction(() => document.title.includes('Work · Nova'))
      await page.goForward()
      await page.getByText('Also connected through sam@example.com').waitFor()
      assert({
        given: 'a bookmarked Calendars page and back and forward navigation',
        should: 'show both accounts in the directory, with a stable title and no agent controls',
        actual: [
          title.includes('Calendars'),
          (await page.title()) === title,
          await access.count(),
          await page.locator('.sky-calendar-list section').count(),
        ],
        expected: [true, true, 0, 2],
      })
      await page.getByRole('button', { name: '‹ Connections' }).click()
      await page.waitForFunction(() => document.title === 'sky · Connections')
      directory.calendars = []
      await page.getByRole('link', { name: 'Calendars', exact: true }).click()
      const calendarList = page.locator('.sky-calendar-list')
      const connect = calendarList.getByRole('link', { name: 'Connect Google' })
      await connect.waitFor()
      const target = await connect.getAttribute('href')
      offline = true
      await calendarList.getByRole('button', { name: 'Refresh' }).click()
      await calendarList.getByRole('alert').waitFor()
      assert({
        given: 'a new user opening Calendars from Connections and a failed refresh',
        should: 'keep the section title and offer the Google setup link',
        actual: [await page.title(), target, await calendarList.getByRole('alert').innerText()],
        expected: [
          title,
          '/settings/connections/google',
          'Could not load calendars. Check the Google connection and retry.',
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
      await main.getByRole('link', { name: /Atlas/ }).click()
      await main.getByRole('link', { name: 'Settings', exact: true }).click()
      await main.getByRole('link', { name: /Danger Zone/ }).click()
      await page.reload()
      const button = main.getByRole('button', { name: 'Delete agent' })
      await button.click()
      const modal = page.getByRole('dialog', { name: 'Delete Atlas?' })
      const confirm = modal.getByRole('button', { name: 'Move to Trash' })
      await modal.getByRole('button', { name: 'Cancel' }).click()
      await modal.waitFor({ state: 'hidden' })
      assert({
        given: 'a direct Danger Zone reload and a cancelled deletion',
        should: 'leave the agent running without submitting a request',
        actual: [await page.title(), deletes, rows[0]?.status],
        expected: ['sky · Danger Zone · Atlas · Agents', 0, 'running'],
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
      await page.goto(directory + '/atlas/settings/danger')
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
    name: 'Create connects Codex once, allows cancellation and waits for the Mac before granting the new VM access',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-builder-codex-'))
    const { agents, rows } = fixture()
    agents.inference = {
      harnessChanged: () => {},
      repair: () => {},
      disconnect: () => {},
      start: () => () => {},
      prepareChat: async () => {},
      async settings() {
        return { enabled: false, connected: false, usage: { day: '2026-01-01', requests: 0, images: 0, models: {} } }
      },
    }
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let attempts = 0
    const canceled = Promise.withResolvers<void>()
    const login = spyOn(codexLogin, 'connectCodex').mockImplementation(async (signal, progress) => {
      progress('checking')
      if (++attempts === 1) {
        progress('authorizing')
        signal.addEventListener('abort', () => canceled.resolve(), { once: true })
        await canceled.promise
        signal.throwIfAborted()
      }
      progress('verifying')
    })
    let browser
    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('No test address')
      const base = 'http://127.0.0.1:' + addr.port
      const data = {
        ...blank(),
        shared: false,
        harness: 'codex',
        outcome: 'Prepare a weekly brief.',
        edits: { name: 'Atlas' },
      }
      const session = await app.request(base + '/agents/_api/builder/sessions', {
        method: 'POST',
        headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({ data, step: 'review' }),
      })
      const { id } = await session.json()
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(8000)
      await page.goto(base + '/agents/new/' + id + '?step=review')
      const create = page.getByRole('button', { name: 'Create Atlas' })
      await create.click()
      const dialog = page.getByRole('dialog', { name: 'Connect Codex' })
      await dialog.getByText(/Finish signing in/).waitFor()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await dialog.waitFor({ state: 'hidden' })
      await Promise.race([
        canceled.promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Login did not cancel')), 3000)),
      ])
      assert({
        given: 'a canceled ChatGPT sign-in',
        should: 'leave the draft ready and create no VM',
        actual: [rows.length, attempts, await create.isEnabled()],
        expected: [0, 1, true],
      })
      await create.click()
      await page.waitForFunction(() => document.title === 'sky · Chat · Atlas · Agents')
      assert({
        given: 'a single click on Create with an existing session',
        should: 'create exactly one agent with the requested grant',
        actual: [attempts, rows.map((a) => a.harness)],
        expected: [2, ['codex']],
      })
    } finally {
      canceled.resolve()
      login.mockRestore()
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Unfinished Setups confirms deletion, protects new edits and hides the last deleted draft',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-setup-delete-'))
    const { agents } = fixture()
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      const base = 'http://127.0.0.1:' + address.port
      const sessions = base + '/agents/_api/builder/sessions'
      const data = { ...blank(), outcome: 'Review Atlas reports and flag any overdue tasks before the next meeting.' }
      const headers = { origin: base, 'content-type': 'application/json' }
      const saved = await app.request(sessions, {
        method: 'POST',
        headers,
        body: JSON.stringify({ data, step: 'outcome' }),
      })
      const { id, revision } = await saved.json()
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(8000)
      const pending = await (await app.request(sessions)).json()
      const completed = { ...pending.sessions[0], id: id + '-2', title: 'Finished setup', created: 'Beacon' }
      await page.route(
        sessions,
        (route) => route.fulfill({ json: { sessions: [completed, ...pending.sessions], unreadable: 0 } }),
        { times: 1 },
      )
      await page.goto(base + '/agents')
      const section = page.getByRole('region', { name: 'Unfinished Setups' })
      const remove = section.getByRole('button', { name: /Delete setup .*Atlas/ })
      const dialog = page.getByRole('dialog', { name: 'Delete this setup?' })
      const cancel = dialog.getByRole('button', { name: 'Cancel' })
      const confirm = dialog.getByRole('button', { name: 'Move to Trash' })
      await remove.waitFor()
      assert({
        given: 'a phone loading the previous service’s response while it waits to restart',
        should: 'only offer actions for the draft and fit its description on the page',
        actual: [
          await section.getByRole('link').count(),
          await section.getByRole('button').count(),
          await section.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ],
        expected: [1, 1, true],
      })
      await maybeScreenshot(page, 'agent-setup-draft-mobile.png')
      await remove.click()
      await cancel.click()
      await section.getByRole('link', { name: /Resume/ }).click()
      const outcome = page.getByRole('textbox', { name: 'What would you like to hand off?' })
      await outcome.waitFor()
      const resumed = await outcome.inputValue()
      await page.goBack()
      await remove.click()
      await confirm.waitFor()
      await app.request(sessions + '/' + id, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ data: { ...data, outcome: 'Review Atlas budgets.' }, step: 'outcome', revision }),
      })
      await confirm.click()
      await dialog.getByRole('alert').filter({ hasText: 'changed in another tab' }).waitFor()
      await cancel.click()
      await section.getByText('Review Atlas budgets.').waitFor()
      assert({
        given: 'a canceled deletion and an edit from another tab while confirming',
        should: 'allow resuming after cancellation and show the latest draft after the conflict',
        actual: [resumed, await page.title()],
        expected: [data.outcome, 'sky · Agents'],
      })
      await remove.click()
      await maybeScreenshot(dialog, 'agent-setup-delete.png')
      await confirm.click()
      await section.waitFor({ state: 'hidden' })
      assert({
        given: 'confirmation for the last unfinished setup',
        should: 'move the revised draft to Trash and clear its tab copy',
        actual: [
          await readdir(path.join(root, '.trash', id)).then((files) => files.sort()),
          await page.evaluate((key) => sessionStorage.getItem('sky:agent-setup:' + key), id),
          await page.title(),
        ],
        expected: [['1.json', '2.json'], null, 'sky · Agents'],
      })
      await page.evaluate((draft) => {
        localStorage.setItem('sky:new-agent:v1', '["atlas"]')
        localStorage.setItem('sky:new-agent:v1:["atlas"]', JSON.stringify({ data: draft, step: 'outcome' }))
        localStorage.setItem('sky:new-agent:v1:[]', 'unrelated')
      }, data)
      await page.reload()
      await section.getByRole('button', { name: /Delete setup .*browser/ }).click()
      await dialog.getByRole('button', { name: 'Delete draft' }).click()
      await section.waitFor({ state: 'hidden' })
      assert({
        given: 'an older browser draft scoped to one collection',
        should: 'only remove that draft and its shortcut',
        actual: await page.evaluate(() =>
          ['sky:new-agent:v1', 'sky:new-agent:v1:["atlas"]', 'sky:new-agent:v1:[]'].map((key) =>
            localStorage.getItem(key),
          ),
        ),
        expected: [null, null, 'unrelated'],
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
    name: 'Review lets the owner upload, replace and remove a photo before creating the agent',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 45000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-builder-photo-'))
    const { agents, rows } = fixture()
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('No test address')
      const base = 'http://127.0.0.1:' + addr.port
      const data = { ...blank(), shared: false, outcome: 'Prepare a weekly brief.', edits: { name: 'Atlas' } }
      const session = await app.request(base + '/agents/_api/builder/sessions', {
        method: 'POST',
        headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({ data, step: 'review' }),
      })
      const { id } = await session.json()
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(8000)
      await page.addInitScript(() => localStorage.setItem('mantine-color-scheme-value', 'dark'))
      await page.goto(base + '/agents/new/' + id + '?step=review')
      const main = page.locator('.sky-agents')
      const button = (name: string) => main.getByRole('button', { name, exact: true })
      const photo = main.locator('.builder-person img')
      const choose = async (label: string, buffer: Buffer) => {
        const chooser = page.waitForEvent('filechooser')
        await button(label).click()
        await (await chooser).setFiles({ name: 'sample.png', mimeType: 'image/png', buffer })
      }
      const png = Buffer.from(PNG_1X1_BASE64, 'base64')
      await choose('Upload photo', png)
      await photo.evaluate((img) => (img as HTMLImageElement).decode())
      const first = await photo.getAttribute('src')
      await choose('Change photo', Buffer.from('broken'))
      await main.getByRole('alert').filter({ hasText: 'couldn’t read this photo' }).waitFor()
      assert({
        given: 'a broken replacement',
        should: 'keep the original preview and allow the owner to retry',
        actual: [await photo.getAttribute('src'), await button('Change photo').isEnabled()],
        expected: [first, true],
      })
      await button('Remove photo').click()
      await main.locator('.builder-appearance').waitFor()
      await choose('Choose a profile photo for Atlas', png)
      await button('Remove photo').waitFor()
      const jpeg = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 240
        canvas.height = 120
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#217a94'
        ctx.fillRect(60, 0, 120, 120)
        ctx.fillStyle = '#f9cb86'
        ctx.fillRect(90, 30, 60, 60)
        return canvas.toDataURL('image/jpeg').split(',')[1]!
      })
      await main.locator('input[type=file]').setInputFiles({
        name: 'sample.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from(jpeg, 'base64'),
      })
      await page.waitForFunction(
        () => document.querySelector<HTMLImageElement>('.builder-person img')?.naturalWidth === 120,
      )
      const selected = await photo.getAttribute('src')
      await maybeScreenshot(page, 'agent-photo-review-mobile.png')
      await button('Save & exit').click()
      await main
        .getByRole('link', { name: /Resume/ })
        .first()
        .waitFor()
      await page.evaluate(() => sessionStorage.clear())
      await main
        .getByRole('link', { name: /Resume/ })
        .first()
        .click()
      await photo.evaluate((img) => (img as HTMLImageElement).decode())
      await button('Back to interview').click()
      await page.goBack()
      await button('Create Atlas').waitFor()
      await page.goForward()
      await button('Review now').waitFor()
      await page.goBack()
      await photo.evaluate((img) => (img as HTMLImageElement).decode())
      assert({
        given: 'the saved setup after resuming, Back and Forward',
        should: 'restore the chosen image and title without the photo prompt or generation notice',
        actual: [
          await photo.getAttribute('src'),
          await page.title(),
          await main.locator('.builder-appearance').count(),
          await main.getByText(/Sky creates a profile photo/).count(),
          await main.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ],
        expected: [selected, 'sky · Meet Atlas · New Agent', 0, 0, true],
      })
      await page.setViewportSize({ width: 1380, height: 920 })
      await maybeScreenshot(page, 'agent-photo-review.png')
      await button('Create Atlas').click()
      await button('View and download Atlas’s photo').waitFor()
      const installed = await agents.portrait('atlas')
      const preview = await app.request(base + selected)
      assert({
        given: 'a landscape photo on the review screen',
        should: 'create the agent with that exact square PNG without requesting image generation',
        actual: [
          installed?.readUInt32BE(16),
          installed?.readUInt32BE(20),
          installed?.equals(Buffer.from(await preview.arrayBuffer())),
          rows[0]?.portraitRequested,
          await page.title(),
        ],
        expected: [120, 120, true, undefined, 'sky · Chat · Atlas · Agents'],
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
    name: 'Local files offer a folder alongside the next question or before direct review and never imply a grant',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-builder-files-'))
    const { agents, rows } = fixture()
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1320, height: 850 } })
      page.setDefaultTimeout(8000)
      const base = 'http://127.0.0.1:' + addr.port + '/agents/new?fresh=1'
      const main = page.locator('.sky-agents')
      const button = (name: string) => main.getByRole('button', { name, exact: true })
      const outcome = main.getByRole('textbox', { name: 'What would you like to hand off?' })
      const brief = {
        name: '',
        role: 'Catalog researcher',
        outcome: 'Identify samples and file each image by supplier.',
        responsibilities: 'Compare catalog photos and request approval before ordering samples.',
        success: 'Every sample has a source.',
        approach: 'Ask before placing an order.',
        personality: 'Be observant and direct.',
      }
      const question = 'What should happen to an uncertain match?'
      const interview: InterviewRequest[] = []
      const identities: unknown[] = []
      const preview = { files: 6, bytes: 48000, types: ['jpg'] }
      const selection = {
        id: crypto.randomUUID(),
        name: 'Atlas samples',
        access: readOnly,
        preview: { top: preview, all: preview },
      }
      let picks = 0
      await page.route('**/agents/_api/folders/pick', (route) =>
        route.fulfill({ json: { selection: ++picks === 1 ? null : selection } }),
      )
      await page.route('**/agents/_api/guidance', (route) => {
        const input: InterviewRequest = route.request().postDataJSON()
        interview.push(input)
        const done = input.finish || input.exchanges.length > 0
        return route.fulfill({
          json: {
            brief,
            destination: 'agent',
            portraitSubject: 'man',
            resources: ['folder', 'mkdir', 'move', 'purchasing', 'calendars'],
            question: done ? '' : question,
            choices: done ? [] : ['Ask me', 'Skip it'],
            multiple: false,
            reflection: 'You need reliable matches.',
          },
        })
      })
      await page.route('**/agents/_api/identity', (route) => {
        identities.push(route.request().postDataJSON())
        return identities.length === 1
          ? route.fulfill({
              json: [
                { name: 'Marcus', subject: 'man', description: 'early forties, curious eyes, neatly trimmed beard' },
              ],
            })
          : route.fulfill({ status: 503, json: { message: 'Please retry.' } })
      })
      await page.goto(base)
      await outcome.fill('Organize the images in a folder on my Mac.')
      await button('Send').click()
      await button('Set up later').waitFor()
      await maybeScreenshot(page, 'agent-folder-step.png')
      await page.goBack()
      await outcome.waitFor()
      await page.goForward()
      await button('Set up later').waitFor()
      await page.reload()
      await button('Link folder').waitFor()
      assert({
        given: 'an interview waiting for a local folder, revisited through history and reload',
        should: 'restore the step without opening a native picker, requesting a name or repeating the interview',
        actual: [await page.title(), interview.length, identities.length, picks],
        expected: ['sky · Catalog researcher · New Agent', 1, 0, 0],
      })
      await button('Link folder').click()
      await button('Link folder').click()
      const picker = page.getByRole('dialog', { name: 'Link Folder' })
      await picker.getByText(/Still needed.*Include subfolders.*Create subfolders.*Move or rename/).waitFor()
      await picker.getByLabel('Include subfolders').check()
      await picker
        .getByText('Create subfolders', { exact: true })
        .locator('..')
        .getByText('Ask', { exact: true })
        .click()
      await picker.getByRole('button', { name: 'Add folder' }).click()
      await main.getByRole('heading', { name: question }).waitFor()
      await button('Ask me').click()
      const liveBrief = main.getByRole('complementary', { name: 'Agent Brief' })
      await liveBrief.getByText('v2', { exact: true }).waitFor()
      assert({
        given: 'the last answer and a partial folder selection',
        should: 'keep the folder and missing permissions visible without generating an identity or creating an agent',
        actual: [
          await liveBrief.getByText(/Still needed/).innerText(),
          await main.getByRole('textbox', { name: 'Your answer' }).isVisible(),
          identities.length,
          rows.length,
        ],
        expected: ['Atlas samples · Still needed · Move or rename', true, 0, 0],
      })
      await button('Review agent setup').click()
      await main.getByRole('heading', { name: 'Meet Marcus' }).waitFor()
      await main.getByText('Required Resources').waitFor()
      await main.getByText('Atlas samples').waitFor()
      await main.getByText('Purchasing', { exact: true }).waitFor()
      await main.getByText(/Choose availability or event details for each calendar/).waitFor()
      await maybeScreenshot(page, 'agent-required-resources.png')
      const { role, personality } = brief
      assert({
        given: 'a linked folder, one permission set to Ask and an answer',
        should: 'resume the question, show missing access and send only creative context to the identity model',
        actual: [
          await main.getByText(/Still needed/).innerText(),
          interview.length,
          interview.at(-1)?.exchanges,
          identities,
          rows.length,
        ],
        expected: [
          'Still needed for this work · Move or rename',
          2,
          [{ question, answer: 'Ask me' }],
          [{ role, outcome: brief.outcome, personality, subject: 'man', previous: [] }],
          0,
        ],
      })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await button('Create Marcus').waitFor()
      await main.getByText('Atlas samples').waitFor()
      await maybeScreenshot(page, 'agent-required-resources-phone.png')
      assert({
        given: 'a small screen and a reload',
        should: 'keep the review and name without making another identity request',
        actual: [await page.title(), identities.length, await main.evaluate((e) => e.scrollWidth <= e.clientWidth)],
        expected: ['sky · Meet Marcus · New Agent', 1, true],
      })
      await button('Regenerate').click()
      await main.getByRole('alert').filter({ hasText: 'Please retry.' }).waitFor()
      assert({
        given: 'a failed regeneration',
        should: 'leave the approved suggestion and folder selection in place',
        actual: [await button('Create Marcus').isEnabled(), await main.getByText('Atlas samples').isVisible()],
        expected: [true, true],
      })
      await page.goto(base)
      await outcome.fill('Review a different local folder.')
      await button('Review now').click()
      await button('Set up later').click()
      await button('Edit name and role').waitFor()
      assert({
        given: 'a direct review, a deferred folder and an unavailable identity model',
        should: 'show a working Link folder button and an editable placeholder without granting access',
        actual: [
          await button('Link folder').isVisible(),
          await main.getByText(/Using a placeholder/).isVisible(),
          picks,
          rows.length,
        ],
        expected: [true, true, 2, 0],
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
    name: 'Automations hands off an editable request and its answers without starting an agent interview',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agent-handoff-'))
    const { agents, rows } = fixture()
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('No test address')
      const base = 'http://127.0.0.1:' + addr.port
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(8000)
      const request = 'Watch for new stories about Atlas.'
      const question = 'What should happen after a match?'
      const answer = 'Learn which stories matter and recommend a response.'
      const original = 'Keep our research library up to date.'
      const outcome = page.getByRole('textbox', { name: 'What would you like to hand off?' })
      const sent: string[] = []
      await page.route('**/agents/_api/guidance', (route) => {
        sent.push(route.request().postData()!)
        return route.abort()
      })
      await page.route('**/automations/_api/drafts', (route) =>
        route.fulfill({ json: route.request().method() === 'GET' ? [] : { revision: 1 } }),
      )
      await page.route('**/automations/_api/setup', (route) => {
        const answered = route.request().postDataJSON().answers.length > 0
        return route.fulfill({
          json: {
            destination: answered ? 'agent' : 'automation',
            understanding: request,
            reply: 'I can help with that.',
            gaps: [],
            related: [],
            question: answered ? null : { field: 'scope', prompt: question, choices: [] },
          },
        })
      })
      const fresh = base + '/agents/new?step=outcome&fresh=1'
      await page.goto(fresh)
      await outcome.fill(original)
      await page.goto(base + '/automations/new')
      const intro = page.getByRole('textbox', { name: 'Describe your automation' })
      await intro.fill(request)
      await intro.press('Enter')
      await page.getByRole('heading', { name: question }).waitFor()
      const reply = page.getByRole('textbox', { name: 'Reply to Sky' })
      await reply.fill(answer)
      await reply.press('Enter')
      await page.getByRole('button', { name: 'Set up an agent' }).click()
      await outcome.waitFor()
      await maybeScreenshot(page, 'agent-handoff-mobile.png')
      assert({
        given: 'a switch from Automations with a clarification and an existing unsent agent request',
        should: 'prefill only the conversation in the editor and leave the URL, grants and model untouched',
        actual: [
          await outcome.inputValue(),
          page.url(),
          await page.title(),
          sent,
          rows.length,
          await page.locator('.sky-builder').evaluate((node) => node.scrollWidth <= node.clientWidth),
        ],
        expected: [request + '\n\n' + question + '\n' + answer, fresh, 'sky · New Agent', [], 0, true],
      })
      await outcome.fill('Handle the Atlas research brief.')
      await page.reload()
      const edited = await outcome.inputValue()
      await page.goto(base + '/agents')
      await page.getByRole('button', { name: /New agent/ }).click()
      assert({
        given: 'a reload and a return to the ordinary New Agent screen',
        should: 'keep the two unsent drafts independent',
        actual: [edited, await outcome.inputValue(), sent, rows.length],
        expected: ['Handle the Atlas research brief.', original, [], 0],
      })
      await page.getByRole('button', { name: 'Configure manually' }).click()
      await page.getByRole('button', { name: 'Edit name and role' }).waitFor()
      assert({
        given: 'manual setup from the opening prompt',
        should: 'reuse the request without interviewing or creating the agent',
        actual: [await page.locator('.builder-summary').innerText(), sent, rows.length],
        expected: [original, [], 0],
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
    name: 'The agent interview follows the answers, reviews one brief and opens the new agent in Chat',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-agents-browser-'))
    const { agents, rows } = fixture()
    const codingModel = 'default-openrouter-deepseek-v4.1-flash-1214'
    const list = agents.list
    agents.list = async () => ({
      ...(await list()),
      codingModels: [{ value: codingModel, label: 'DeepSeek V4.1 Flash 1214' }],
    })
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
      const next = button('Send').or(button('Continue'))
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
      let suggestion = 0
      await page.route('**/agents/_api/identity', (route) => {
        const name = 'Atlas' + String.fromCharCode(65 + suggestion++)
        return route.fulfill({ json: [{ name, subject: 'woman', description: 'Editorial style ' + suggestion }] })
      })
      await page.route('**/agents/_api/guidance', async (route) => {
        const input: InterviewRequest = route.request().postDataJSON()
        sent.push(input)
        if (input.description === 'Offline request')
          return route.fulfill({ status: 503, json: { message: 'Check the agent builder model.' } })
        if (input.description === single) {
          const answered = input.exchanges.length > 0
          return route.fulfill({
            json: {
              ...reply,
              multiple: false,
              choices: answered ? [] : ['Only me', 'The whole team'],
              question: answered ? '' : reply.question,
              reflection: answered ? 'I have enough for a first draft.' : reply.reflection,
              brief: answered ? { ...reply.brief, approach: 'Only the owner reviews each story.' } : reply.brief,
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
              brief: { ...reply.brief, approach: 'Ask Editorial and Communications to review each story.' },
            },
          })
        return route.fulfill({
          json: {
            ...reply,
            trace: { model: 'sample-model', effort: 'high', prompt: 'v1', time: '2031-01-15T09:00:00Z', attempts: 1 },
          },
        })
      })
      await outcome.waitFor()
      await maybeScreenshot(page, 'agent-builder-first.png')
      const previous = sent.length
      const starter = main.locator('.builder-idea').first()
      assert({
        given: 'the initial prompt',
        should: 'keep inspiration collapsed until requested',
        actual: [await starter.count(), await button('Need inspiration?').isVisible()],
        expected: [0, true],
      })
      await button('Need inspiration?').click()
      await starter.getByRole('button').click()
      await main.getByRole('heading', { name: reply.question }).waitFor()
      assert({
        given: 'a starter example',
        should: 'begin one interview immediately with the outcome and no notebook evidence',
        actual: [sent.length - previous, sent.at(-1)?.description, sent.at(-1)?.exchanges],
        expected: [
          1,
          'Review contracts before I sign. Catch costly terms, suggest better wording and flag renewals before I’m locked in.',
          [],
        ],
      })
      await page.goBack()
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
        expected: [1, false, false, true],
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
        expected: ['sky · New Automation', routine, base + '/automations/new', [], 0],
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
        should: 'retain the description and link to the model that handles the interview',
        actual: [
          await outcome.inputValue(),
          await main.getByText(/Check the agent builder model/).isVisible(),
          await main.getByRole('link', { name: 'Agent builder model' }).getAttribute('href'),
        ],
        expected: ['Offline request', true, '/settings/ai/models/tasks/agent-builder'],
      })
      await button('Edit brief myself').click()
      await main.getByText('Offline request', { exact: true }).waitFor()
      await button('Back to interview').click()
      await outcome.fill(single)
      const beforeEnter = sent.length
      await outcome.press('Shift+Enter')
      assert({
        given: 'a longer description',
        should: 'allow paragraphs without submitting',
        actual: [await outcome.inputValue(), sent.length],
        expected: [single + '\n', beforeEnter],
      })
      await outcome.press('Enter')
      const rail = main.getByRole('complementary', { name: 'Agent Brief' })
      await rail.getByText(reply.brief.outcome).waitFor()
      await rail.getByText(reply.brief.responsibilities).waitFor()
      await button('Hide brief').click()
      await main.getByRole('button', { name: /Agent Brief · v1/ }).click()
      await rail.getByRole('button', { name: 'Edit what success looks like' }).click()
      const criteria = rail.getByRole('textbox', { name: 'What success looks like' })
      await criteria.fill('Confirm every source before drafting.')
      await rail.getByRole('button', { name: 'Done' }).click()
      await rail.getByText('Confirm every source before drafting.').waitFor()
      const beforeChoice = sent.length
      const beforeNames = suggestion
      await button('Only me').click()
      await rail.getByText('v2', { exact: true }).waitFor()
      await rail.getByText('Only the owner reviews each story.').waitFor()
      await main.locator('.sky-chat-transcript').getByText(reply.reflection).waitFor()
      await main.getByText('I have enough for a first draft.').waitFor()
      const conversation = main.locator('.builder-conversation')
      const reviewSetup = conversation.getByRole('button', { name: 'Review agent setup', exact: true })
      assert({
        given: 'Sky’s reply that the brief is ready',
        should: 'offer one next step in the conversation and leave the brief panel for editing',
        actual: [
          await reviewSetup.isVisible(),
          await rail.getByRole('button', { name: /^Review/ }).count(),
          await button('Review now').count(),
        ],
        expected: [true, 0, 0],
      })
      assert({
        given: 'a complete reply submitted with a single click after a direct edit',
        should: 'keep the conversation, editable brief and local wording together until explicit review',
        actual: [
          sent.length - beforeChoice,
          sent.at(-1),
          await main.locator('.sky-chat-transcript, .sky-composer-shell, .sky-plan-panel').count(),
          await rail.getByText('Confirm every source before drafting.').isVisible(),
          suggestion - beforeNames,
          rows.length,
        ],
        expected: [
          1,
          { description: single, exchanges: [{ question: reply.question, answer: 'Only me' }], finish: false },
          3,
          true,
          0,
          0,
        ],
      })
      await maybeScreenshot(page, 'agent-builder-ready.png')
      await page.reload()
      await rail.getByText('Confirm every source before drafting.').waitFor()
      await main.locator('.sky-bubble-text').filter({ hasText: 'Only me' }).waitFor()
      await reviewSetup.click()
      await button('Back to interview').waitFor()
      assert({
        given: 'a reload and an explicit review of the current draft',
        should: 'reuse the answers and proposal without another interview',
        actual: sent.length,
        expected: beforeChoice + 1,
      })
      await button('Back to interview').click()
      await main.getByRole('textbox', { name: 'Your answer' }).fill('Review the wording as well.')
      await next.click()
      await rail.getByText('v3', { exact: true }).waitFor()
      assert({
        given: 'a correction after reviewing the agent',
        should: 'keep the full submitted exchange and include the new direction',
        actual: sent.at(-1)?.exchanges,
        expected: [
          { question: reply.question, answer: 'Only me' },
          { question: 'What would you like to change?', answer: 'Review the wording as well.' },
        ],
      })
      await rail.getByText('Earlier proposals (2)').click()
      await rail.getByRole('button', { name: 'Restore', exact: true }).last().click()
      await page.getByRole('button', { name: 'Restore proposal' }).click()
      await rail.getByText('v1', { exact: true }).waitFor()
      await page.reload()
      await button('Only me').waitFor()
      await rail.getByText(reply.brief.approach).waitFor()
      assert({
        given: 'restoring the first proposal and reloading',
        should: 'resume the original question without replaying it or losing manual edits',
        actual: [
          sent.length,
          await rail.getByText('Confirm every source before drafting.').isVisible(),
          await main.locator('.sky-bubble-text').count(),
        ],
        expected: [beforeChoice + 2, true, 1],
      })
      await rail.getByRole('button', { name: 'Use Sky’s suggestion' }).click()
      await button('Change description').click()
      await outcome.fill('Complete description')
      await next.click()
      await rail.getByText(reply.brief.outcome).waitFor()
      await reviewSetup.click()
      await main.getByRole('heading', { name: 'Meet Avery', exact: true }).waitFor()
      const finished = sent.length
      const oldStep = new URL(page.url())
      oldStep.searchParams.set('step', '0')
      await page.goto(oldStep.href)
      await rail.getByText(reply.brief.outcome).waitFor()
      assert({
        given: 'a link to a ready proposal with no question',
        should: 'still allow a correction without another model request',
        actual: [sent.length, await main.getByRole('textbox', { name: 'Your answer' }).isVisible()],
        expected: [finished, true],
      })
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
      await notes.press('Shift+Enter')
      await notes.pressSequentially('Check the date.')
      await maybeScreenshot(page, 'agent-builder-expanded.png')
      await notes.press('Control+Enter')
      await main.getByRole('heading', { name: 'When should a story be escalated?' }).waitFor()
      await rail.getByText('v2', { exact: true }).waitFor()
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
        expected: ['Include the author.\nCheck the date.', 'true', 'true'],
      })
      await page.goForward()
      await button('Save & exit').click()
      const count = sent.length
      await main
        .getByRole('link', { name: /Resume/ })
        .first()
        .click()
      await notes.waitFor()
      const sessionLink = new URL(page.url())
      const sessionId = sessionLink.pathname.match(/^\/agents\/new\/([^/]+)$/)?.[1] ?? null
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
      await button('More options').click()
      await page.getByRole('menuitem', { name: 'Copy session link' }).click()
      await main.getByText('Session link copied').waitFor()
      const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()))
      const other = await browser.newPage({ viewport: { width: 1100, height: 800 } })
      other.setDefaultTimeout(8000)
      let replays = 0
      await other.route('**/agents/_api/guidance', (route) => {
        replays++
        return route.abort()
      })
      await other.goto(base + '/agents/new?step=3')
      await other.getByText('Setup unavailable in this tab').waitFor()
      await other.goto(sessionLink.href)
      await other.getByRole('heading', { name: 'When should a story be escalated?' }).waitFor()
      await other.locator('.sky-bubble-text').filter({ hasText: 'Include the author' }).waitFor()
      await other.goto(copied.href)
      await other.getByText('Details for turn 1').click()
      await other.getByText(/sample-model · high effort/).waitFor()
      await maybeScreenshot(other, 'agent-setup-transcript.png')
      assert({
        given: 'a setup opened from an unrelated browser without local state',
        should: 'open at the same question and copy a stable transcript without sending the answers again',
        actual: [
          !!sessionId,
          copied.pathname === '/agents/new/' + sessionId,
          copied.searchParams.has('revision'),
          copied.href.includes('Editorial'),
          await other.title(),
          replays,
        ],
        expected: [true, true, true, false, 'sky · Press relations · Setup Transcript', 0],
      })
      await other.setViewportSize({ width: 390, height: 844 })
      assert({
        given: 'a transcript with model details on a phone',
        should: 'fit without horizontal scrolling',
        actual: await other.locator('.builder-transcript').evaluate((node) => node.scrollWidth <= node.clientWidth),
        expected: true,
      })
      await maybeScreenshot(other, 'agent-setup-transcript-phone.png')
      await other.getByText('Draft Brief').click()
      await other.getByText('Draft Brief').scrollIntoViewIfNeeded()
      await maybeScreenshot(other, 'agent-setup-transcript-end.png')
      await other.close()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await notes.waitFor()
      await maybeScreenshot(page, 'agent-builder-interview-mobile.png')
      await main.getByRole('button', { name: /Agent Brief/ }).click()
      const panel = page.getByRole('dialog', { name: /Agent Brief/ })
      await panel.getByText(reply.brief.responsibilities).waitFor()
      await maybeScreenshot(page, 'agent-brief-mobile.png')
      await panel.getByRole('button', { name: 'Edit responsibility' }).click()
      await panel.getByRole('textbox', { name: 'Responsibility' }).fill('Focus on local stories.')
      await maybeScreenshot(page, 'agent-brief-edit-mobile.png')
      assert({
        given: 'the brief on a phone',
        should: 'keep editing in the drawer and leave review in the conversation without horizontal overflow',
        actual: [
          await panel.getByRole('button', { name: 'Done' }).isVisible(),
          await panel.getByRole('button', { name: /^Review/ }).count(),
          await panel.locator('.builder-brief').evaluate((el) => el.scrollWidth <= el.clientWidth),
        ],
        expected: [true, 0, true],
      })
      await panel.getByRole('button', { name: 'Cancel' }).click()
      await panel.getByText(reply.brief.outcome).waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert({
        given: 'a saved interview on a phone',
        should: 'restore an open question without spending another request',
        actual: [await page.title(), sent.length, await main.evaluate((e) => e.scrollWidth <= e.clientWidth)],
        expected: ['sky · Press relations · New Agent', count, true],
      })
      await notes.fill('Escalate missing sources.')
      await conversation.getByRole('button', { name: 'Review now' }).click()
      await button('Edit name and role').waitFor()
      assert({
        given: 'an early review with details in the answer box',
        should: 'keep every answer and generate one editable proposal',
        actual: sent.at(-1),
        expected: {
          description: chosen,
          finish: true,
          exchanges: [
            { question: reply.question, answer: 'Editorial\nCommunications\nInclude the author.\nCheck the date.' },
            { question: 'When should a story be escalated?', answer: 'Escalate missing sources.' },
          ],
        },
      })
      await maybeScreenshot(page, 'agent-builder-review-mobile.png')
      const names = new Set<string>()
      const beforeRegeneration = sent.length
      const photoDescription = main.locator('.builder-appearance')
      const firstLook = await photoDescription.innerText()
      await button('Regenerate').click()
      await button('Regenerate').waitFor()
      assert({
        given: 'another identity on the review screen',
        should: 'change the name and proposed photo without another interview or creation request',
        actual: [
          await main.getByRole('heading', { name: 'Meet Avery', exact: true }).count(),
          (await photoDescription.innerText()) !== firstLook,
          sent.length,
          created,
        ],
        expected: [0, true, beforeRegeneration, undefined],
      })
      await button('Edit name and role').click()
      const identity = page.getByRole('dialog', { name: 'Name and Role' })
      const name = identity.getByRole('textbox', { name: 'Name', exact: true })
      for (let i = 0; i < 4; i++) {
        names.add(await name.inputValue())
        const regenerate = identity.getByRole('button', { name: 'Regenerate name and photo description' })
        await regenerate.click()
        await regenerate.waitFor()
      }
      await name.fill('Atlas')
      const appearance = 'Man with short curls and blue glasses'
      await identity.getByRole('textbox', { name: 'Photo description' }).fill(appearance)
      await identity.getByRole('button', { name: 'Close', exact: true }).last().click()
      const beforeRevisit = sent.length
      await button('Back to interview').click()
      await reviewSetup.waitFor()
      await maybeScreenshot(page, 'agent-builder-ready-mobile.png')
      await reviewSetup.click()
      await main.getByRole('heading', { name: 'Meet Atlas', exact: true }).waitFor()
      assert({
        given: 'returning to the conversation after editing the agent name',
        should: 'keep the manual change on review without sending anything',
        actual: [sent.length, await page.title()],
        expected: [beforeRevisit, 'sky · Meet Atlas · New Agent'],
      })
      const create = button('Create Atlas')
      const inView = () =>
        create.evaluate(
          (el) => el.getBoundingClientRect().bottom <= window.innerHeight && el.getBoundingClientRect().top >= 0,
        )
      assert({
        given: 'the mobile review with a proposed identity',
        should: 'keep Create visible without separate portrait and billing checkboxes',
        actual: [
          names.size,
          await main.getByRole('checkbox').count(),
          await create.isEnabled(),
          await inView(),
          await main.evaluate((e) => e.scrollWidth <= e.clientWidth),
        ],
        expected: [4, 0, true, true, true],
      })
      await main.locator('summary').filter({ hasText: 'Settings & Access' }).click()
      const sharing = check('Use my AI connections')
      assert({
        given: 'an expanded settings panel',
        should: 'share models by default and keep Create in reach',
        actual: [await sharing.isChecked(), await inView()],
        expected: [true, true],
      })
      const preview = { files: 150, bytes: 900000, types: ['jpg'] }
      const selected = {
        id: 'b5cc5d22-54b2-49cd-a64b-8c0415aee38f',
        name: 'Samples',
        access: readOnly,
        preview: { top: preview, all: preview },
      }
      await page.route('**/agents/_api/folders/pick', (route) => route.fulfill({ json: { selection: selected } }))
      await button('Link folder').click()
      const folder = page.getByRole('dialog', { name: 'Link Folder' })
      await folder.getByLabel('Folder name').fill('Products')
      await folder.getByLabel('Include subfolders').check()
      await folder
        .getByText('Create subfolders', { exact: true })
        .locator('..')
        .getByText('Allow', { exact: true })
        .click()
      await folder
        .getByText('Move or rename', { exact: true })
        .locator('..')
        .getByText('Allow', { exact: true })
        .click()
      await folder.getByText('Move to Trash', { exact: true }).locator('..').getByText('Ask', { exact: true }).click()
      await maybeScreenshot(page, 'folder-access.png')
      await folder.getByRole('button', { name: 'Add folder' }).click()
      await main.getByText('Products', { exact: true }).waitFor()
      await main.getByLabel('Machine preset').click()
      await page.getByRole('option', { name: 'Heavy Coding' }).click()
      const harness = main.getByRole('combobox', { name: 'Coding harness', exact: true })
      await harness.click()
      await page.getByRole('option', { name: /Codex/ }).click()
      const codex = main.getByRole('combobox', { name: 'Codex model', exact: true })
      await codex.waitFor()
      assert({
        given: 'the Codex harness on a small screen',
        should: 'show its preset and disclose subscription use without offering it for Reasoning',
        actual: [
          await codex.inputValue(),
          await check('Also use this model for Reasoning').count(),
          await main.getByText(/Uses your Codex subscription/).isVisible(),
          await main.evaluate((e) => e.scrollWidth <= e.clientWidth),
        ],
        expected: ['Default · GPT-6.3 Astra (High)', 0, true, true],
      })
      await harness.click()
      await page.getByRole('option', { name: 'Pi', exact: true }).click()
      await main.getByLabel('Coding model', { exact: true }).click()
      await page.getByRole('option', { name: 'DeepSeek V4.1 Flash 1214', exact: true }).click()
      await check('Also use this model for Reasoning').check()
      await main.getByLabel('OpenRouter $ per 1M tokens').fill('1.25')
      await main.getByRole('link', { name: /Connect OpenRouter/ }).waitFor()
      await sharing.uncheck()
      await check('Take initiative').uncheck()
      await page.setViewportSize({ width: 1380, height: 920 })
      await page.reload()
      await create.waitFor()
      assert({
        given: 'a direct load of the review',
        should: 'keep the chosen name and review title',
        actual: [await page.title(), await photoDescription.innerText()],
        expected: ['sky · Meet Atlas · New Agent', 'Photo · ' + appearance],
      })
      await maybeScreenshot(page, 'agent-builder-review.png')
      const exporting = page.waitForEvent('download')
      await button('More options').click()
      await page.getByRole('menuitem', { name: 'Download brief' }).click()
      const text = await readFile(await (await exporting).path(), 'utf8')
      assert({
        given: 'the downloaded proposal',
        should: 'include approved wording and omit private evidence',
        actual: [text.includes('Escalate missing sources.'), text.includes('sample count')],
        expected: [true, false],
      })
      await main.getByRole('button', { name: /^Full Brief/ }).click()
      const briefDialog = page.getByRole('dialog', { name: 'Full Brief' })
      await briefDialog.getByRole('button', { name: 'Edit what success looks like' }).click()
      const success = briefDialog.getByRole('textbox', { name: 'What success looks like' })
      await success.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.type(' Confirm the date.')
      await briefDialog.getByRole('button', { name: 'Done' }).click()
      await briefDialog.getByRole('button', { name: 'Close', exact: true }).last().click()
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
        expected: {
          workPolicy: {
            version: 2,
            autoComplete: true,
            initiative: false,
            checkFirst: false,
            automaticCheckout: false,
            monitorFolders: true,
          },
          portrait: true,
          appearance,
          plan: plans['Heavy Coding'],
          codingModel,
          useForReasoning: true,
          folders: [
            {
              ...selected,
              name: 'Products',
              access: { ...readOnly, subfolders: true, mkdir: 'allow', move: 'allow', trash: 'review' },
            },
          ],
        },
      })
      const notebook = main.getByRole('link', { name: /Open notebook/ })
      await notebook.waitFor()
      assert({
        given: 'a revised success criterion',
        should: 'submit Markdown and open the created profile with a separate notebook',
        actual: [
          rows[0]?.success.includes('Confirm the date.'),
          !rows[0]?.responsibilities.includes('### Initiative'),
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
      await main.getByText('Final Brief').click()
      await main
        .getByText(/Confirm the date\./)
        .last()
        .waitFor()
      const back = await page.title()
      assert({
        given: 'Back after creating an agent',
        should: 'preserve the final brief in a read-only transcript',
        actual: [await create.count(), await outcome.count(), rows.length],
        expected: [0, 0, 1],
      })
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
        expected: ['sky · Atlas · Setup Transcript', 'sky · Chat · Atlas · Agents', true, []],
      })
      await main.getByRole('link', { name: /All agents/ }).click()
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
      await main.getByRole('button', { name: /New agent/ }).click()
      await outcome.fill('A new setup')
      await button('Save & exit').click()
      const resume = main.getByRole('link', { name: /A new setup/ })
      await resume.waitFor()
      assert({
        given: 'one completed agent and a newly saved draft',
        should: 'show only the draft under Unfinished Setups',
        actual: [
          await page.title(),
          await main.getByRole('region', { name: 'Unfinished Setups' }).getByRole('link').count(),
        ],
        expected: ['sky · Agents', 1],
      })
      await maybeScreenshot(main, 'agent-setup-history.png')
      await resume.click()
      await outcome.waitFor()
      const secondId = new URL(page.url()).pathname.match(/^\/agents\/new\/([^/]+)$/)?.[1] ?? null
      const beforeTranscript = sent.length
      await page.goto(copied.href)
      await main.getByText('Draft Brief').waitFor()
      assert({
        given: 'an earlier transcript link after finishing an agent and starting another',
        should: 'retain the original interview independently of both sessions',
        actual: [
          Boolean(secondId && secondId !== sessionId),
          await main.getByText('Final Brief').count(),
          await main.getByText('When should a story be escalated?').isVisible(),
          sent.length,
        ],
        expected: [true, 0, true, beforeTranscript],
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
      await page.waitForFunction(() => document.title === 'sky · About Me')
      assert({
        given: 'an agent viewing its own profile',
        should: 'offer the local photo without accessing a host registration',
        actual: await page.getByRole('link', { name: 'Download photo' }).getAttribute('href'),
        expected: '/agents/_api/_self/portrait?v=' + agents.identity()?.portraitVersion,
      })
      await side.locator('.sky-agent-clock').click()
      await page.waitForFunction(() => document.title === 'sky · Clock')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · About Me')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Clock')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: /More · Atlas/ }).click()
      const menu = page.getByRole('dialog', { name: 'More' })
      await menu.locator('.sky-agent-identity').waitFor()
      assert({
        given: 'the phone menu after navigating to About Me and back to Clock',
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

test('Software changes are restricted to the registered owner and exact actions', async () => {
  const { agents } = fixture()
  const seen: unknown[] = []
  agents.software = {
    start: () => () => {},
    prepare: () => undefined,
    disconnect: () => {},
    async profile(key, input) {
      seen.push([key, input])
      return {
        registration: 'atlas',
        settings: { install: 'automatic', maintenance: true },
        history: [],
        connected: true,
      }
    },
  }
  const app = createTestHttpApp(['/sample/time'], { agents })
  const url = 'http://localhost/agents/_api/atlas/software'
  const post = (body: unknown, origin = 'http://localhost') =>
    app.request(url, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const change = { action: 'settings', registration: 'atlas', settings: { install: 'ask', maintenance: true } }
  const invalid = await post({ ...change, command: 'id' })
  const foreign = await post(change, 'https://example.org')
  const valid = await post(change)
  agents.identity = () => ({ name: 'Atlas', role: 'Editor', key: '_self' })
  const guest = await post(change)
  assert({
    given: 'a command override, another origin, the owner and a nested agent',
    should: 'only forward the owner’s validated settings',
    actual: [invalid.status, foreign.status, valid.status, guest.status, seen],
    expected: [400, 403, 200, 403, [['atlas', change]]],
  })
})

test(
  {
    name: 'Profile software shows inventory, package review, controls and history across navigation',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-software-browser-'))
    const { agents } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    const id = 'b0c58249-6227-48cc-8cee-978e07792a43'
    const changes: string[] = []
    const report: SoftwareReport = {
      registration: 'atlas',
      connected: true,
      settings: { install: 'automatic', maintenance: true },
      daily: 1700000000000,
      versions: { smolvm: '1.0.0' },
      tools: [{ name: 'ffmpeg', version: '7.1' }],
      inventory: {
        installed: [
          { name: 'jq', version: '1.7' },
          { name: 'ffmpeg', version: '6.1' },
        ],
        kernel: '6.1',
        freeKiB: 8388608,
      },
      history: [
        {
          id,
          kind: 'install',
          at: 1700000000000,
          packages: ['openssh-server'],
          changes: [{ name: 'openssh-server', version: '9.6' }],
          message: 'Review changes to system packages.',
          status: 'review',
        },
      ],
    }
    agents.software = {
      start: () => () => {},
      prepare: () => undefined,
      disconnect: () => {},
      async profile(_key, command) {
        if (command && command !== 'scheduled') {
          changes.push(command.action)
          if (command.action === 'settings') report.settings = command.settings
          if (command.action === 'decline')
            report.history.unshift({
              ...report.history[0],
              id: 'decision',
              status: 'denied',
              reviewed: id,
              message: 'Declined by the owner.',
            })
          if (command.action === 'check') report.running = 'Checking Ubuntu updates'
          if (command.action === 'tools') report.toolsChecked = 1700000000000
        }
        return report
      },
    }
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
      page.setDefaultTimeout(7500)
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas?tab=profile')
      await page.waitForFunction(() => location.pathname === '/agents/atlas/settings' && !location.search)
      await page.getByRole('link', { name: /Software & Updates/ }).click()
      const section = page.getByRole('region', { name: 'Software & Updates', exact: true })
      const show = section.getByText('Review · openssh-server', { exact: true })
      await show.waitFor()
      await maybeScreenshot(section, 'software.png')
      await section.getByLabel('Filter packages').fill('ffm')
      const packages = section.getByRole('listitem')
      await packages.filter({ hasText: 'ffmpeg Ubuntu' }).getByText('6.1', { exact: true }).waitFor()
      await packages.filter({ hasText: 'ffmpeg Flox' }).getByText('7.1', { exact: true }).waitFor()
      await section.getByRole('button', { name: 'Decline' }).click()
      await show.waitFor({ state: 'hidden' })
      await section.getByText('Declined by the owner.', { exact: false }).waitFor()
      await section.getByText('Ask before installing', { exact: true }).click()
      await section.getByText(/Review the packages and dependencies/).waitFor()
      const maintenanceSwitch = section.getByRole('switch', { name: 'Automatic maintenance' })
      await maintenanceSwitch.focus()
      await maintenanceSwitch.press('Space')
      await page.waitForFunction(
        () =>
          !(document.querySelector('input[aria-label="Automatic maintenance"]') as HTMLInputElement | null)?.checked,
      )
      await section.getByRole('button', { name: 'Check portable tools' }).click()
      await section.getByText(/Last Flox check/).waitFor()
      await section.getByRole('button', { name: 'Check for updates now' }).click()
      await section.getByRole('status').waitFor()
      const title = await page.title()
      await page.getByRole('link', { name: 'Work', exact: true }).click()
      await page.goBack()
      await section.getByRole('status').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await maybeScreenshot(section, 'software-phone.png')
      const fits = await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      await page.goForward()
      await section.waitFor({ state: 'hidden' })
      assert({
        given: 'direct Settings navigation, a review and an update request',
        should: 'keep the sub-page title, persist owner choices and fit mobile',
        actual: [title, await page.title(), changes, report.settings, fits],
        expected: [
          'sky · Software & Updates · Atlas · Agents',
          'sky · Work · Atlas · Agents',
          ['decline', 'settings', 'settings', 'tools', 'check'],
          { install: 'ask', maintenance: false },
          true,
        ],
      })
    } finally {
      await browser?.close()
      server.close()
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
    harnessChanged: () => {},
    repair: () => {},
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
  const unlimited = await send({ enabled: true })
  agents.identity = () => ({ name: 'Atlas', role: 'Editor', key: '_self' })
  const guest = await send(grant)
  assert({
    given:
      'cross-origin, destination override, invalid limit, capped and unlimited owner grants, and nested agent attempts',
    should: 'accept only the explicit local grants',
    actual: [foreign.status, extra.status, outOfRange.status, owner.status, unlimited.status, guest.status, seen],
    expected: [
      403,
      400,
      400,
      200,
      200,
      404,
      [
        { key: 'atlas', ...grant },
        { key: 'atlas', enabled: true },
      ],
    ],
  })
})

test(
  {
    name: 'An agent maintenance decision stays out of the sidebar and opens from the agent',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 40000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-maintenance-browser-'))
    const { agents, rows } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    const id = 'b'.repeat(64)
    const target = 'a'.repeat(40)
    const revision = 'c'.repeat(64)
    const message = 'Update needs a decision.'
    const at = epochMillisecondsNow()
    rows[0].maintenance = [
      { id, target, at, state: 'decision', message },
      { id: 'old', at, state: 'verified', message: 'The scheduled retry succeeded.', workId: 'sample-repair' },
    ]
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
      page.setDefaultTimeout(9000)
      let reads = 0
      const answers: unknown[] = []
      await page.route('**/service/status', (route) =>
        route.fulfill({
          json: {
            data: {
              pending: null,
              holding: [],
              // An older host can still include agent alerts alongside actual service notices.
              update: { id: 'test', phase: 'failed', message: 'Example service issue.' },
              agents: [{ key: 'atlas', name: 'Atlas', message, workId: 'sample-repair' }],
            },
          },
        }),
      )
      await page.route('**/agents/_api/atlas/maintenance/*', (route) => {
        if (route.request().method() === 'POST') answers.push(route.request().postDataJSON())
        else reads++
        return route.fulfill({
          json: {
            agent: 'atlas',
            id,
            target,
            revision: answers.length ? undefined : revision,
            summary: 'Which version should I check?',
            evidence: 'Saved the old tool. <img src="/sample.png">',
            answered: !!answers.length,
          },
        })
      })
      const base = 'http://127.0.0.1:' + addr.port
      await page.goto(base + '/agents/atlas')
      await page.getByText('Example service issue.').waitFor()
      const duplicates = await page.locator('.sky-restart').filter({ hasText: 'Atlas' }).count()
      await page.getByRole('link', { name: 'Review maintenance' }).click()
      const card = page.getByRole('region', { name: 'Maintenance' })
      await card.waitFor()
      const title = await page.title()
      const lazy = reads
      await card.getByText('Review update', { exact: true }).click()
      const input = card.getByRole('textbox', { name: 'Your decision' })
      const answer = 'Check the version already installed.'
      await input.fill(answer)
      await card.getByRole('button', { name: 'Reload report' }).click()
      await page.waitForFunction(() => document.title === 'sky · Software & Updates · Atlas · Agents')
      const kept = await input.inputValue()
      await card.getByRole('button', { name: 'Send answer' }).click()
      await card.getByText('Answer saved', { exact: false }).waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      const fits = await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      const href = await card.getByRole('link', { name: 'View repair report' }).getAttribute('href')
      const images = await card.locator('img').count()
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Chat · Atlas · Agents')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Software & Updates · Atlas · Agents')
      assert({
        given: 'an older service and an owner opening a decision from the agent, reloading and answering from Settings',
        should: 'omit the duplicate alert, read on demand, keep the reply intact and preserve links and titles',
        actual: [duplicates, title, lazy, kept, answers, fits, href, images, await page.title()],
        expected: [
          0,
          'sky · Software & Updates · Atlas · Agents',
          0,
          answer,
          [{ target, revision, answer }],
          true,
          '/agents/atlas/work/sample-repair',
          0,
          'sky · Software & Updates · Atlas · Agents',
        ],
      })
    } finally {
      await browser?.close()
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'An agent whose VM went down shows what Sky did about it and what is left to do',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 40000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-restart-browser-'))
    const { agents, rows } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No test address')
    const started: string[] = []
    const control = agents.control
    agents.control = async (key, action) => {
      started.push(action)
      await control(key, action)
    }
    const day = 24 * 60 * 60_000
    const command = "smolvm --state-dir '/sample/agents/atlas/vm' machine credentials remove --name sky-agent example"
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
      page.setDefaultTimeout(8000)
      const main = page.locator('.sky-agents')
      const show = async (agent: Partial<AgentSummary>, shot: string, tab = '') => {
        Object.assign(rows[0], { restarted: undefined, down: undefined, removeCredentials: undefined }, agent)
        rows[0].hasCredentialBindings = !!agent.removeCredentials
        await page.goto('http://127.0.0.1:' + addr.port + '/agents/atlas' + tab)
        await main.getByRole('heading', { name: 'Atlas', exact: true }).waitFor()
        await maybeScreenshot(page, shot)
        const buttons = await main.getByRole('button', { name: /Start agent|Retry setup/ }).allInnerTexts()
        return [
          await main.getByText(/Restarted at \d\d:\d\d/).count(),
          await main.getByText(command).count(),
          ...buttons,
        ]
      }
      const now = epochMillisecondsNow()
      const recent = await show({ restarted: now - day / 2 }, 'agent-restarted.png')
      const old = await show({ restarted: now - day - 1000 }, 'agent-restarted-long-ago.png')
      const running = await show({ removeCredentials: command }, 'agent-credential.png', '/profile')
      const machine = '/settings/machine'
      const restart = main.getByRole('button', { name: 'Restart agent' })
      await show({ removeCredentials: command }, 'agent-restart-blocked.png', machine)
      const cannotStart = await restart.isDisabled()
      await show({ status: 'stopped' }, 'agent-machine-stopped.png', machine)
      const whileStopped = await restart.count()
      await show(
        { status: 'failed', unresponsive: true, message: 'Sky did not answer.' },
        'agent-unresponsive.png',
        machine,
      )
      assert({
        given: 'a direct credential, a stopped VM and a verified VM with an unresponsive service',
        should: 'only enable restart for the last VM and preserve the direct settings title',
        actual: [cannotStart, whileStopped, await restart.isEnabled(), await page.title()],
        expected: [true, 0, true, 'sky · Machine & Work Limits · Atlas · Agents'],
      })
      delete rows[0].unresponsive
      const failed = await show({ status: 'failed', message: 'Setup failed. Sample.' }, 'agent-setup-failed.png')
      const down = await show({ message: 'The VM went down.', down: true }, 'agent-down.png')
      const blocked = await show({ down: true, removeCredentials: command }, 'agent-down-credential.png')
      await main.getByRole('button', { name: 'Start agent' }).click()
      await main.getByRole('button', { name: 'Start agent' }).waitFor({ state: 'hidden' })
      assert({
        given: 'an agent that Sky restarted, one that keeps going down and one that a direct credential holds back',
        should: 'show the restart for a day, offer Start instead of setup, and give the command that unblocks it',
        actual: { recent, old, running, failed, down, blocked, started },
        expected: {
          recent: [1, 0],
          old: [0, 0],
          running: [0, 1],
          failed: [0, 0, 'Retry setup'],
          down: [0, 0, 'Start agent'],
          blocked: [0, 1, 'Start agent'],
          started: ['start'],
        },
      })
    } finally {
      await browser?.close()
      await new Promise((resolve) => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Broker access, Work decisions and Activity use separate owner views',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 40000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-access-browser-'))
    const { agents, rows } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    rows[0].hasCredentialBindings = true
    const { createBrokerManager } = await import('#lib/agents/broker/manager.ts')
    const { logEvent, saveRegistry } = await import('#lib/agents/broker/state.ts')
    const { broker } = await import('#lib/agents/broker/dispatch.ts')
    const roots = {
      DIR_SKY_LOCAL: path.join(root, 'agent'),
      DIR_USER_DATA: path.join(root, 'data'),
      DIR_BASE: path.join(root, 'notes'),
    }
    const account = 'b0c58249-6227-48cc-8cee-978e07792a44'
    await saveRegistry(root, [
      { id: account, provider: 'slack', identity: 'T1/U1', label: 'Atlas in Example', home: 'atlas' },
    ])
    const manager = createBrokerManager(agents, { DIR_SKY_LOCAL: root, agentRoots: () => roots }, () => () => {})
    agents.broker = {
      ...manager,
      profile: async (...args) => ({ ...(await manager.profile(...args)), heartbeat: epochMillisecondsNow() }),
      activity: async (...args) => ({ ...(await manager.activity(...args)), heartbeat: epochMillisecondsNow() }),
    }
    await agents.broker.profile('atlas', {
      action: 'grant',
      registration: 'atlas',
      account,
      previous: null,
      access: { targets: ['C000001'], read: true, draft: true, deliver: false, send: 'review' },
    })
    const api = broker(agents, { key: 'atlas', owner: root, registration: 'atlas', roots, binary: '' })
    const turn = 'cf683140-f1f1-4802-a644-348759b5ce11'
    const finish = await manager.beginWork('atlas', 'chat', turn)
    await api.request({ turn, request: { op: 'send', account, target: 'C000001', text: 'Sample pending message' } })
    await finish(true)
    for (let i = 1; i <= 60; i++) {
      await logEvent(roots.DIR_SKY_LOCAL, 'linux', 'observed', 'worker · PID ' + i, undefined, {
        process: { pid: i, parent: 1, uid: 1000, start: String(i), name: 'worker' },
        operation: 'process',
        evidence: 'reported',
      })
    }
    await logEvent(roots.DIR_SKY_LOCAL, 'network', 'denied', '203.0.113.7:443')
    const endpoint = { ip: '192.0.2.10', port: 443, transport: 'tcp' as const, host: 'example.com' }
    const flow = await logEvent(
      roots.DIR_SKY_LOCAL,
      'network',
      'allowed',
      '192.0.2.10:443 · reported example.com',
      undefined,
      {
        endpoint,
        operation: 'tcp',
        evidence: 'confirmed',
        permission: 'observe',
      },
    )
    await logEvent(roots.DIR_SKY_LOCAL, 'linux', 'observed', 'curl · PID 123', flow.id, {
      process: { pid: 123, parent: 2, uid: 1000, start: '345', name: 'curl' },
      endpoint: { ...endpoint, host: undefined },
      match: flow.id,
      operation: 'socket',
      evidence: 'reported',
    })
    await logEvent(roots.DIR_SKY_LOCAL, 'linux', 'warning', 'Process sample truncated. Some events may be missing.')
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
      page.setDefaultTimeout(6500)
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/activity')
      const activity = page.getByRole('region', { name: 'Broker activity' })
      await activity.getByText('203.0.113.7:443').waitFor()
      await maybeScreenshot(page, 'activity.png')
      const timeline = activity.locator('.sky-activity-timeline')
      const popup = page.getByRole('dialog')
      const closeDetails = () => popup.getByRole('button', { name: 'Close details' }).click()
      const visibleEntries = await timeline
        .getByRole('listitem')
        .evaluateAll((rows) => rows.filter((row) => row.getBoundingClientRect().bottom <= window.innerHeight).length)
      await timeline.getByText('Requested approval to send via Slack').waitFor()
      await timeline.getByText('60 Linux process samples').click()
      await timeline.getByRole('button', { name: 'Earlier events' }).waitFor()
      await timeline.getByRole('button', { name: 'Back to previous activity' }).click()
      await timeline.getByRole('button', { name: '1 to check' }).click()
      await page.getByRole('menuitem', { name: /Monitoring gap/ }).click()
      await timeline.getByText('Some events may be missing. Check the monitoring status.').waitFor()
      await timeline.getByRole('button', { name: 'Back to previous activity' }).click()
      await activity.getByRole('button', { name: 'Monitoring', exact: true }).click()
      await popup.getByText(/Network controls are off.*Linux process samples are arriving/).waitFor()
      await closeDetails()
      await activity.getByRole('button', { name: 'Network Destinations' }).click()
      await popup.getByText('TCP 192.0.2.10:443').waitFor()
      await maybeScreenshot(popup, 'activity-network.png')
      await popup.getByText('TCP 192.0.2.10:443').click()
      await timeline.getByText('TCP 192.0.2.10:443').waitFor()
      await timeline.getByText('Linux reported a TCP socket').click()
      await popup.getByRole('definition').filter({ hasText: 'curl · PID 123' }).waitFor()
      await popup.getByRole('button', { name: 'Possible Mac match' }).click()
      await timeline.getByText('192.0.2.10:443 · reported example.com').waitFor()
      await timeline.getByRole('button', { name: 'Clear filters' }).click()
      await timeline.getByRole('button', { name: 'Search activity' }).click()
      await timeline.getByLabel('Search activity').fill('C000001')
      await timeline.getByRole('button', { name: 'Filter activity, All events' }).click()
      await page.getByRole('menuitem', { name: 'Messaging', exact: true }).click()
      const search = await timeline.getByLabel('Search activity').inputValue()
      await timeline.getByText('Requested approval to send via Slack').click()
      await popup.getByRole('button', { name: 'Follow action' }).click()
      await timeline.getByText('Action history').waitFor()
      await timeline.getByRole('button', { name: 'Activity period, All history' }).waitFor()
      const metadata = await page.request.get(
        'http://127.0.0.1:' + address.port + '/agents/_api/atlas/activity?feed=highlights',
      )
      const payload = await metadata.text()
      const sanitized = payload.includes('C000001') && !payload.includes('Sample pending message')
      await page.setViewportSize({ width: 390, height: 844 })
      await timeline.getByRole('button', { name: 'Clear filters' }).click()
      await timeline.getByText('1 Linux socket sample').waitFor()
      await page.mouse.move(1, 1)
      await maybeScreenshot(page, 'activity-phone.png')
      await timeline.getByText('Requested approval to send via Slack').click()
      await popup.getByRole('button', { name: 'Open Work' }).waitFor()
      const activityFits = await activity.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      const detailsFit = await popup.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      await maybeScreenshot(popup, 'activity-mobile.png')
      assert({
        given: 'a long stream of Linux events and an earlier request for approval',
        should: 'show several entries immediately, preserve search when filtering and fit on a phone',
        actual: [visibleEntries >= 4, search, activityFits, detailsFit],
        expected: [true, 'C000001', true, true],
      })
      await closeDetails()
      await timeline.getByRole('button', { name: 'Network', exact: true }).click()
      await popup.getByText('TCP 192.0.2.10:443').waitFor()
      await popup.getByText('How to read these records').click()
      await popup.getByText(/Host names are unverified/).scrollIntoViewIfNeeded()
      await maybeScreenshot(page, 'activity-mobile-network.png')
      await closeDetails()
      await page.getByRole('link', { name: /Open notebook/ }).waitFor()
      await page.setViewportSize({ width: 1280, height: 920 })
      await page.getByRole('button', { name: 'Agent actions' }).click()
      await page.getByRole('menuitem', { name: 'Stop agent' }).click()
      const dialog = page.getByRole('dialog', { name: 'Stop Atlas?' })
      await dialog.getByText(/Sky can’t restart this VM with network controls/).waitFor()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      const title = await page.title()
      await page.getByRole('link', { name: 'Settings', exact: true }).click()
      await page.getByRole('link', { name: /Security & Controls/ }).click()
      const security = page.getByRole('region', { name: 'Security & Controls' })
      await security.getByText(/remove the direct binding in SmolVM/).waitFor()
      await page.getByRole('link', { name: /All Settings/ }).click()
      await page.getByRole('link', { name: /Accounts & Permissions/ }).click()
      const accounts = page.getByRole('region', { name: 'Accounts & Permissions' })
      await accounts.getByText(/Slack · Atlas/).waitFor()
      await accounts.getByRole('button', { name: 'Permissions' }).click()
      const sheet = page.getByRole('dialog', { name: /Slack · Atlas/ })
      const channelInput = sheet.getByLabel('Slack channel IDs')
      await channelInput.fill('C000002')
      await channelInput.press('Enter')
      const noContent = !(await accounts.innerText()).includes('Sample pending message')
      await sheet.getByRole('button', { name: 'Cancel' }).click()
      await sheet.waitFor({ state: 'hidden' })
      await maybeScreenshot(accounts, 'broker-profile.png')
      await page.setViewportSize({ width: 390, height: 844 })
      const fits = await accounts.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      await api.request({ op: 'harness.fallback', reason: 'rate_limit', phase: 'completed' })
      await accounts.getByRole('button', { name: 'Approvals · 1' }).click()
      const work = page.getByRole('region', { name: 'Pending Approvals' })
      await work.getByText('Sample pending message').waitFor()
      const info = page.getByRole('status').filter({ hasText: 'Atlas switched from Codex to Pi' })
      await info.getByText(/Codex reached a rate limit. Pi completed the step/).waitFor()
      const workTitle = await page.title()
      await work.getByRole('button', { name: 'Decline' }).click()
      await work.getByText('Request declined.').waitFor()
      await page.goBack()
      await accounts.getByRole('button', { name: 'Approvals · 0' }).waitFor()
      await page.goForward()
      await accounts.waitFor({ state: 'hidden' })
      await info.getByRole('link', { name: 'View Activity' }).click()
      await activity.getByText('Switched from Codex to Pi', { exact: true }).waitFor()
      await activity.getByText('Declined by owner').waitFor()
      assert({
        given: 'an agent with a pending Slack send and a denied network connection',
        should: 'show only metadata outside Work and preserve the titles on navigation',
        actual: [
          title,
          workTitle,
          await page.title(),
          noContent,
          fits,
          sanitized,
          metadata.headers()['cache-control'],
          (await agents.broker.profile('atlas')).pending.length,
        ],
        expected: [
          'sky · Activity · Atlas · Agents',
          'sky · Work · Atlas · Agents',
          'sky · Activity · Atlas · Agents',
          true,
          true,
          true,
          'private, no-store',
          0,
        ],
      })
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas')
      const tabs = page.getByRole('navigation', { name: 'Atlas', exact: true })
      for (const tab of ['Chat', 'Heartbeat', 'Needs You', 'Work', 'Activity']) {
        const link = tabs.getByRole('link', { name: tab, exact: true })
        if (tab !== 'Chat') await link.click()
        await tabs.locator('[aria-current="page"]').filter({ hasText: tab }).waitFor()
        await info.getByText(/Codex reached a rate limit. Pi completed the step/).waitFor()
        assert({
          given: 'a recent harness switch on ' + tab,
          should: 'show a single timed notice even without a guest connection',
          actual: [
            await info.count(),
            await info.locator('span').innerText().then(Boolean),
            await info.getByRole('link').count(),
          ],
          expected: [1, true, tab === 'Activity' ? 0 : 1],
        })
      }
    } finally {
      await browser?.close()
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)
test(
  {
    name: 'Needs You applies exactly one reviewed linked folder change through the owner broker',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1' || process.platform !== 'darwin',
    timeout: 40000,
  },
  async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-folder-review-')))
    const owner = path.join(root, 'runtime')
    const key = 'atlas'
    const roots = {
      DIR_SKY_LOCAL: path.join(owner, 'agents', key),
      DIR_BASE: path.join(root, 'notes', 'agents', key),
      DIR_USER_DATA: path.join(root, 'data', 'agents', key),
    }
    const dir = path.join(root, 'Samples')
    const { agents, rows } = fixture()
    await agents.create({ ...pressRelations, name: 'Atlas' })
    await mkdir(dir)
    await mkdir(roots.DIR_SKY_LOCAL, { recursive: true })
    await writeFile(
      path.join(roots.DIR_SKY_LOCAL, 'agent.json'),
      JSON.stringify({ ...pressRelations, name: 'Atlas', key, port: 14000, timezone: 'UTC' }),
    )
    const config = { DIR_SKY_LOCAL: owner, agentRoots: () => roots }
    const host = createAgentsHost(config)
    const registration = await host.withAgent(key, async (record) => record.registration)
    rows[0].registration = registration
    const { createBrokerManager } = await import('#lib/agents/broker/manager.ts')
    const { broker } = await import('#lib/agents/broker/dispatch.ts')
    const { pickFolder } = await import('#lib/agents/folders/owner.ts')
    agents.broker = createBrokerManager(host, config, () => () => {})
    const app = createTestHttpApp([path.join(root, 'time')], { agents })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    let browser
    try {
      const selection = (await pickFolder(owner, roots, async () => dir))!
      selection.access.create = 'review'
      await host.workspace.folders(key, { registration, action: 'link', selection })
      const api = broker(host, { owner, key, roots, registration, binary: '' })
      const asked = await api.request({
        op: 'folder.create',
        folder: selection.id,
        path: 'report.md',
        content: 'Approved text',
      })
      if (!asked.reference) throw new Error(asked.message)
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1100, height: 820 } })
      page.setDefaultTimeout(8000)
      await page.goto('http://127.0.0.1:' + address.port + '/needs-you')
      await page.locator('.sky-ny-row').filter({ hasText: 'report.md' }).getByRole('button', { name: 'Review' }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('Approved text', { exact: true }).waitFor()
      const before = await readdir(dir)
      await maybeScreenshot(page, 'needs-you-folder.png')
      await dialog.getByRole('button', { name: 'Approve once' }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert({
        given: 'a file creation awaiting review in Needs You',
        should: 'create exactly the reviewed text only after approval and consume the pending request',
        actual: [
          before,
          await readFile(path.join(dir, 'report.md'), 'utf8'),
          (await agents.broker.profile(key)).pending.length,
        ],
        expected: [[], 'Approved text', 0],
      })
      await page.goto('http://127.0.0.1:' + address.port + '/agents/atlas/activity')
      await page.getByText('Created a file', { exact: true }).first().waitFor()
      await page
        .getByText(/Samples · Create “report.md”/)
        .first()
        .waitFor()
    } finally {
      await browser?.close()
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)
