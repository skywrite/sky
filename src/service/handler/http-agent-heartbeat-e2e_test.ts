import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import * as manifest from '#commands/all/cli/_commandsManifest.ts'
import * as config from '#config'
import { readHeartbeat } from '#lib/agents/heartbeat.ts'
import { heartbeatReport } from '#lib/agents/heartbeatReport.ts'
import { createAgentsHost } from '#lib/agents/host.ts'
import { pressRelations, selfKey, type AgentSummary } from '#lib/agents/types.ts'
import { hash } from '#lib/outbox/files.ts'
import * as ai from '#lib/workstreams/ai.ts'
import { createWorkstreamStore } from '#lib/workstreams/runtime.ts'
import Automation from '#shared/models/Automation/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { nextCheck } from './agents/heartbeat.ts'
import { createAutomationsHost } from './automations/createAutomationsHost.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'

const endpoint = '/agents/_api/atlas/heartbeat'
const charter =
  '---\nkind: system\nrun: agent:heartbeat\nevery: 5m # keep this\nstatus: active\n---\n\nWatch the library calendar.\n'
const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected work')
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-heartbeat-'))
  const local = {
    ...config,
    HEADLESS: true,
    DIR_TIME: path.join(root, 'time'),
    DIR_SKY_LOCAL: root,
    DIR_BASE: root,
    DIR_USER_DATA: path.join(root, 'data'),
    DIR_STATE: path.join(root, 'state'),
    DIR_AUTOMATIONS: path.join(root, 'automations'),
    FILE_AUTOMATIONS_STATE: path.join(root, 'ledger.json'),
  }
  const timeDir = local.DIR_TIME
  const file = path.join(local.DIR_AUTOMATIONS, 'rounds.md')
  const identity = { name: 'Atlas', role: pressRelations.role }
  await mkdir(local.DIR_AUTOMATIONS)
  await mkdir(path.join(root, 'me'))
  await writeFile(path.join(root, 'me/about.md'), 'Review library events.')
  await writeFile(path.join(root, 'config.jsonc'), JSON.stringify({ agent: identity }))
  await writeFile(file, charter)
  await writeFile(
    path.join(local.DIR_AUTOMATIONS, 'projects.md'),
    '---\nrun: workstreams:scan\nevery: 10m\n---\n\nContinue work.',
  )
  const now = ZonedDateTime.now().toUTC().normalize().plainDateTime
  const runs = Array.from({ length: 36 }, (_, i) => {
    const utc = now
      .addHours(-i / 12)
      .normalize()
      .toString()
    const outcome = i === 15 ? 'failed' : i % 7 === 3 ? 'acted' : 'nothing'
    return {
      utc,
      clock: utc,
      outcome,
      message:
        outcome === 'acted'
          ? 'Prepared a draft.'
          : outcome === 'failed'
            ? 'Calendar unavailable.'
            : 'No new events on the library calendar.',
    }
  })
  const projects = { ...runs[0], message: 'No project review is due.' }
  await writeFile(
    local.FILE_AUTOMATIONS_STATE,
    JSON.stringify({
      version: 1,
      runs: { rounds: runs[0], projects },
      history: { rounds: runs, projects: [projects] },
    }),
  )
  const store = createWorkstreamStore(local)
  const agents = createAgentsHost({
    DIR_SKY_LOCAL: root,
    agentRoots: () => {
      throw new Error('No nested agents')
    },
  })
  const automations = createAutomationsHost(local, {})
  const calls: unknown[] = []
  const catalog = spyOn(manifest, 'getManifest').mockResolvedValue({
    version: 2,
    commands: {
      core: ['agent:heartbeat', 'automations:status'].map((name) => ({
        name,
        description: name,
        flags: [],
        file: path.resolve(import.meta.dir, '../../commands/all', name.replace(':', '/') + '.ts'),
        aiChatTool: false,
      })),
      local: [],
      global: [],
    },
  })
  const plan = spyOn(ai, 'planInitiative').mockImplementation(async (input) => {
    calls.push(input.heartbeat)
    return { task: null, summary: 'Checked the library calendar.' }
  })
  const mode = { legacy: false, wrong: false }
  const guest = createTestHttpApp([timeDir], {
    agents: {
      ...agents,
      identity: () => (mode.wrong ? { ...identity, name: 'Example', key: selfKey } : agents.identity()),
      heartbeat: () => readHeartbeat(local),
    },
    workstreams: {
      store,
      now: () => now.toString(),
      today: () => now.date,
      setup: unexpected,
      automation: async () => ({ name: 'projects', status: 'active' }),
      draft: unexpected,
      run: unexpected,
      planDay: unexpected,
    },
    automations,
  })
  const server = serve({
    fetch: (request) =>
      mode.legacy && request.url.endsWith('/heartbeat') ? new Response(null, { status: 404 }) : guest.fetch(request),
    hostname: '127.0.0.1',
    port: 0,
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No guest address')
  const agent: AgentSummary = {
    ...pressRelations,
    ...identity,
    registration: 'sample',
    key: 'atlas',
    port: address.port,
    status: 'running',
    message: 'Ready',
    timezone: 'UTC',
  }
  const owner = createTestHttpApp([timeDir], {
    agents: {
      ...createAgentsHost({ DIR_SKY_LOCAL: path.join(root, 'owner'), agentRoots: () => local }),
      list: async () => ({ agents: [agent], available: true, timezone: 'UTC' }),
      assignmentPort: async (key) => {
        if (key !== agent.key) throw new Error('Invalid key')
        return agent.port
      },
    },
  })
  const get = async () => heartbeatReport.parse(await (await owner.request(endpoint)).json())
  const post = (body: unknown, origin = 'http://localhost') =>
    owner.request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    })
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    plan.mockRestore()
    catalog.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
  return { file, owner, get, post, close, calls, mode, automations }
}

test('Heartbeat reads real scheduler history and edits only the reviewed charter', async () => {
  const { get, post, close, calls, file, automations } = await fixture()
  try {
    const first = await get()
    const job = first.heartbeat!
    const id = { name: job.name, revision: job.revision }
    assert({
      given: 'a renamed heartbeat and an independent Projects schedule',
      should: 'show checks and the planner separately without invoking a command',
      actual: [
        job.name,
        job.trigger,
        job.runs.length,
        !!job.nextUTC,
        first.projects?.trigger,
        first.planning?.checks,
        calls.length,
      ],
      expected: ['rounds', 'every 5m', 36, true, 'every 10m', 0, 0],
    })
    const pause = await post({ ...id, action: 'status', status: 'paused' })
    const paused = heartbeatReport.parse(await pause.json()).heartbeat!
    const edit = await post({
      name: paused.name,
      revision: paused.revision,
      action: 'save',
      brief: 'Look for new events.',
      schedule: { kind: 'every', interval: '12m' },
    })
    const saved = heartbeatReport.parse(await edit.json()).heartbeat!
    const contents = await readFile(file, 'utf8')
    const manual = heartbeatReport.parse(
      await (await post({ name: saved.name, revision: saved.revision, action: 'run' })).json(),
    )
    assert({
      given: 'pause, edit and an explicit one-off check',
      should: 'preserve the pause, file metadata, schedule and scheduled ledger',
      actual: [
        paused.state,
        paused.nextUTC,
        saved.state,
        saved.trigger,
        saved.brief,
        contents.includes('kind: system'),
        contents.includes('# keep this'),
        manual.manual?.message,
        manual.planning?.checks,
        manual.planning?.lastReview?.summary,
        manual.heartbeat?.runs,
        calls,
      ],
      expected: [
        'paused',
        undefined,
        'paused',
        'every 12m',
        'Look for new events.',
        true,
        true,
        'Checked the library calendar.',
        1,
        'Checked the library calendar.',
        job.runs,
        ['Look for new events.'],
      ],
    })
    assert({
      given: 'a stale revision, a cross-origin browser and unexpected command fields',
      should: 'reject at the owner and under the automation save lock without changing the file',
      actual: [
        (await post({ ...id, action: 'run' })).status,
        (await post({ ...id, action: 'run' }, 'https://example.com')).status,
        (await post({ ...id, action: 'run', run: 'another:command' })).status,
        (await automations.save(job.name, charter, undefined, hash(charter))).kind,
        await automations.runNow(job.name, hash(charter)),
        await readFile(file, 'utf8'),
        calls.length,
      ],
      expected: [409, 403, 400, 'invalid', null, contents, 1],
    })
    const daily = await post({
      name: saved.name,
      revision: saved.revision,
      action: 'save',
      brief: saved.brief,
      schedule: { kind: 'daily', time: '09:15' },
    })
    const at = heartbeatReport.parse(await daily.json()).heartbeat!
    const resumed = heartbeatReport.parse(
      await (await post({ name: at.name, revision: at.revision, action: 'status', status: 'active' })).json(),
    )
    assert({
      given: 'a daily schedule and Resume',
      should: 'restore checks on the new clock',
      actual: [resumed.heartbeat?.state, resumed.heartbeat?.trigger, resumed.heartbeat?.frame],
      expected: ['active', '09:15', 'local'],
    })
  } finally {
    await close()
  }
})

test('Heartbeat isolates the guest and keeps grouped or older automations read-only', async () => {
  const { owner, get, post, mode, calls, file, close } = await fixture()
  try {
    const job = (await get()).heartbeat!
    const run = { name: job.name, revision: job.revision, action: 'run' }
    mode.wrong = true
    const wrong = (await post(run)).status
    mode.wrong = false
    mode.legacy = true
    const legacy = await get()
    const unsupported = (await post(run)).status
    mode.legacy = false
    await writeFile(
      file,
      charter.replace('run: agent:heartbeat', 'commands:\n  - run: workstreams:scan\n  - run: agent:heartbeat'),
    )
    const grouped = await get()
    assert({
      given: 'an identity mismatch, an older guest and a changed group of commands',
      should: 'show bounded history when available without invoking or changing any commands',
      actual: [
        wrong,
        legacy.legacy,
        legacy.heartbeat?.revision,
        legacy.heartbeat?.runs.length,
        legacy.projects?.name,
        unsupported,
        grouped.heartbeat?.grouped,
        grouped.heartbeat?.revision,
        (await post(run)).status,
        calls.length,
        (await owner.request('/agents/_api/_self/heartbeat')).status,
      ],
      expected: [409, true, undefined, 36, 'projects', 409, true, undefined, 409, 0, 404],
    })
  } finally {
    await close()
  }
})

test('Heartbeat predicts the next scheduled minute in the scheduler’s clock', () => {
  const now = new ZonedDateTime('2026-02-06 23:58', 'UTC')
  const row = {
    name: 'rounds',
    run: 'agent:heartbeat',
    trigger: 'every 5m',
    frame: 'elapsed',
    brief: '',
    state: 'active' as const,
    due: false,
    runs: [],
    lastRun: { utc: '2026-02-06 23:57', clock: '2026-02-06 23:57', outcome: 'nothing' as const },
  }
  const extended = Automation.fromMarkdown(charter.replace('every: 5m', 'at: EVERY-FRI 25:15'), 'rounds')
  const zoned = Automation.fromMarkdown(
    charter.replace('every: 5m', 'at: EVERY-SAT 01:15\ntz: America/Chicago'),
    'rounds',
  )
  assert({
    given: 'an interval over midnight and a Friday extended-hour schedule',
    should: 'show absolute times unless already due or paused',
    actual: [
      nextCheck(row, undefined, now),
      nextCheck(row, extended, now),
      nextCheck(row, zoned, now),
      nextCheck({ ...row, due: true }),
      nextCheck({ ...row, state: 'paused' }),
    ],
    expected: ['2026-02-07 00:02', '2026-02-07 01:15', '2026-02-07 07:15', undefined, undefined],
  })
})
