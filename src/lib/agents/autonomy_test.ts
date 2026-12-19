import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { commandOutcome } from '#lib/automations/commandOutcome.ts'
import { invokeAutomation } from '#lib/automations/invoke.ts'
import runDueAutomations from '#lib/automations/runDue.ts'
import { hash } from '#lib/outbox/files.ts'
import * as ai from '#lib/workstreams/ai.ts'
import { scanWorkstreams } from '#lib/workstreams/runner.ts'
import { createWorkstreamsRuntime } from '#lib/workstreams/runtime.ts'
import { setupWorkstreams } from '#lib/workstreams/setup.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runHeartbeat } from './autonomy.ts'
import { receivedIndex } from './collectionSources.ts'
import { agentHeartbeatSetup, readHeartbeat } from './heartbeat.ts'
import { createAgentsHost } from './host.ts'
import { waitForRequest } from './types.ts'

const day = '2026-01-12'
const guestConfig = JSON.stringify({ agent: { name: 'Atlas', role: 'Press relations' } })
const fact = 'The library opens on 2026-02-01.'
const responsibility = 'Prepare an announcement when an opening date is confirmed.'
const sourceId = 'shared-' + 'a'.repeat(16)
const task = {
  sourceId,
  quote: fact,
  roleQuote: responsibility,
  title: 'Library opening',
  objective: 'Write the opening announcement.',
}
const start = { task, summary: 'The opening date is confirmed.' }
const idle = { task: null, summary: 'No opening dates were confirmed.' }

async function fixture(personal = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-initiative-'))
  const local = {
    ...config,
    DIR_SKY_LOCAL: path.join(root, 'local'),
    DIR_USER_DATA: path.join(root, 'data'),
    DIR_BASE: path.join(root, 'book'),
    DIR_TIME: path.join(root, 'book/time'),
    DIR_AUTOMATIONS: path.join(root, 'book/automations'),
    DIR_STATE: path.join(root, 'data/state'),
    FILE_AUTOMATIONS_STATE: path.join(root, 'data/state/runs.json'),
  }
  const profile = path.join(local.DIR_BASE, 'me/about.md')
  const identity = path.join(local.DIR_SKY_LOCAL, 'config.jsonc')
  const shared = path.join(local.DIR_BASE, 'library/Shared')
  const index = receivedIndex(local.DIR_STATE)
  for (const dir of [path.dirname(profile), path.dirname(identity), shared, path.dirname(index)])
    await mkdir(dir, { recursive: true })
  await writeFile(profile, responsibility)
  await writeFile(identity, personal ? '{"headless":true}' : guestConfig)
  let today = day
  const runtime = () => {
    const run = createWorkstreamsRuntime(local)
    spyOn(run.store, 'today').mockImplementation(() => today)
    return run
  }
  const { store } = runtime()
  const agents = createAgentsHost(local)
  const service = () => agentHeartbeatSetup(local, agents.identity)
  const heartbeat = service()
  await heartbeat()
  const share = async (content: string, id = 'a') => {
    const file = 'Library-' + id + '.md'
    await writeFile(path.join(shared, file), content)
    await writeFile(
      index,
      JSON.stringify([
        {
          id: id.repeat(64),
          file,
          title: 'Opening notes',
          fingerprint: hash(content),
          revision: hash(content),
          attachments: [],
        },
      ]),
    )
    return path.join(shared, file)
  }
  const scan = async (time: string) => (await runHeartbeat(local, today + ' ' + time, undefined, runtime().store)).id
  const close = async () => {
    await rm(root, { recursive: true, force: true })
  }
  return {
    local,
    store,
    profile,
    identity,
    share,
    service,
    heartbeat,
    charter: path.join(local.DIR_AUTOMATIONS, 'heartbeat.md'),
    projects: path.join(store.stateDir, 'automations', 'workstreams.md'),
    runtime,
    scan,
    close,
    dayPath: path.join(local.DIR_TIME, dayFile(new PlainDate(day))),
    tomorrow: () => {
      today = '2026-01-13'
    },
  }
}

function scheduledPass(local: typeof config, time: string) {
  const systemNow = new ZonedDateTime(new PlainDateTime(time, day), 'UTC')
  const service = new CommandService(CommandContext.server(local, {}).fork({ systemNow }))
  return runDueAutomations({
    dir: local.DIR_AUTOMATIONS,
    additionalDirs: [path.join(createWorkstreamsRuntime(local).store.stateDir, 'automations')],
    statePath: local.FILE_AUTOMATIONS_STATE,
    systemNow,
    invoke: async ({ name, run, args, context: { now, target } }) =>
      commandOutcome(await invokeAutomation(service, run, args, { name, manual: false, now, target })),
  })
}

test('the scheduler runs an agent’s first role check before any journal day or handoff', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(idle)
  try {
    const pass = await scheduledPass({ ...f.local, HEADLESS: false }, '09:00')
    assert({
      given: 'a new agent with no journal entries, shared documents or assignments',
      should: 'run Heartbeat through the command service before Projects is installed',
      actual: [
        pass.ran.map(({ name, run, outcome, message }) => [name, run, outcome, message]),
        plan.mock.calls.length,
        plan.mock.calls[0]?.[0].profile,
        (await f.store.list()).length,
      ],
      expected: [[['heartbeat', 'agent:heartbeat', 'nothing', idle.summary]], 1, responsibility, 0],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('the scheduled runtime creates, drafts and verifies private work without a chat session', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(start)
  try {
    await f.share(fact)
    await f.scan('08:55')
    const automation = await f.runtime().automation()
    const run = await scanWorkstreams({
      ...f.runtime(),
      now: day + ' 09:00',
      draft: async (input) => {
        if (!JSON.stringify(input.sharedDocuments).includes(fact)) throw new Error('Missing source')
        return { draft: fact, summary: 'Announcement ready.', question: '' }
      },
      verifyAction: async () => ({
        satisfied: true,
        rationale: 'The date is confirmed.',
        artifactEvidence: [fact],
        sourceEvidence: [{ sourceId, quote: fact }],
        requiresExternalResult: false,
        missingInputs: [],
      }),
    })
    const [work] = await f.store.list()
    const projection = await readFile(f.dayPath, 'utf8')
    await f.scan('09:05')
    await f.scan('09:10')
    const quietCalls = plan.mock.calls.length
    await f.share(fact + ' The event is free.')
    await f.scan('09:15')
    assert({
      given: 'a guest role, repeated scans from fresh runtimes and a source update',
      should: 'start one project, credit the agent in Today, ground the draft and wait for the owner',
      actual: [
        automation?.status,
        run.reviewed,
        run.failed,
        (await f.store.list()).length,
        work.title,
        work.history.slice(0, 2).map((e) => e.actor),
        projection.includes('/workstreams/' + work.id + '?activity=draft'),
        work.activities[0].actionVerification?.outcome,
        work.activities[0].state,
        work.assignment?.approvedDigest,
        work.activities[0].outboxId,
        work.reporting.length,
        quietCalls,
        plan.mock.calls.length,
        plan.mock.calls[0][0].profile,
        work.intent.includes(responsibility),
        work.intent.includes(fact),
      ],
      expected: [
        'active',
        1,
        0,
        1,
        task.title,
        ['sky', 'sky'],
        true,
        'accepted',
        'waiting',
        undefined,
        undefined,
        0,
        1,
        2,
        responsibility,
        true,
        true,
      ],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('a dated follow-up brings an unchanged source back when a check is due', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative')
    .mockResolvedValueOnce({ ...idle, revisit: [{ sourceId, on: '2026-01-13' }] })
    .mockResolvedValueOnce(start)
  try {
    await f.share(fact)
    await f.scan('08:00')
    await f.scan('17:00')
    const before = (await f.store.list()).length
    f.tomorrow()
    const project = await f.scan('08:00')
    await f.scan('08:05')
    assert({
      given: 'a document with a future check that stays unchanged across restarts',
      should: 'stay quiet until the appointed day, then reconsider the evidence once',
      actual: [
        before,
        plan.mock.calls.length,
        JSON.stringify(plan.mock.calls[1][0].sharedDocuments).includes(fact),
        (await f.store.list())[0]?.id === project,
      ],
      expected: [0, 2, true, true],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('an interrupted assignment handoff repairs its Today link and grant without another model call', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(start)
  const run = f.runtime()
  const grant = spyOn(run.store, 'configureSky').mockRejectedValueOnce(new Error('Interrupted'))
  try {
    await f.share(fact)
    await runHeartbeat(f.local, day + ' 09:00', undefined, run.store).catch(() => undefined)
    const [partial] = await f.store.list()
    const before = (await f.store.getGrant(partial.id)).mode
    const restored = await f.scan('10:05')
    const today = await readFile(f.dayPath, 'utf8')
    assert({
      given: 'a process lost after linking Today and before the initial grant',
      should: 'recover the exact handoff with one activity, one draft policy and one planning check',
      actual: [
        before,
        partial.id === restored,
        (await f.store.list()).length,
        (await f.store.getGrant(partial.id)).mode,
        today.split('?activity=draft').length - 1,
        plan.mock.calls.length,
      ],
      expected: ['off', true, 1, 'assist', 1, 1],
    })
  } finally {
    grant.mockRestore()
    plan.mockRestore()
    await f.close()
  }
})

test('only Agent mode installs Heartbeat and a restart preserves a pause', async () => {
  const f = await fixture(true)
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(start)
  try {
    await f.share(fact)
    const personal = await readHeartbeat(f.local)
    await f.scan('08:00')
    await writeFile(f.identity, guestConfig)
    await f.heartbeat()
    const charter = await readFile(f.charter, 'utf8')
    await writeFile(f.charter, charter.replace('status: active', 'status: paused'))
    await f.service()()
    await f.scan('08:05')
    const paused = await readHeartbeat(f.local)
    await writeFile(f.charter, charter)
    await writeFile(f.profile, responsibility + '\n\n### Initiative\n\n' + waitForRequest)
    await f.scan('08:10')
    const calls = plan.mock.calls.length
    await writeFile(f.profile, responsibility)
    await f.scan('08:15')
    assert({
      given: 'a headless notebook, later provisioned as an agent, a paused scan and an explicit wait preference',
      should: 'install only after provisioning, honor both pauses and act on the next eligible scan',
      actual: [personal, paused?.status, calls, plan.mock.calls.length, (await f.store.list()).length],
      expected: [undefined, 'paused', 0, 1, 1],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('installing Heartbeat respects an existing automation and a later deliberate removal', async () => {
  const f = await fixture(true)
  try {
    const original = '---\nkind: personal\nrun: automations:status\nevery: 2h\n---\n\nCheck the schedule.\n'
    await mkdir(f.local.DIR_AUTOMATIONS, { recursive: true })
    await writeFile(f.charter, original)
    await writeFile(f.identity, guestConfig)
    await f.heartbeat()
    const installed = await readHeartbeat(f.local)
    await rename(path.join(f.local.DIR_AUTOMATIONS, 'agent-heartbeat.md'), path.join(f.local.DIR_BASE, 'saved.md'))
    await f.service()()
    assert({
      given: 'an unrelated heartbeat.md and an agent whose new automation was moved out of Automations',
      should: 'leave the original intact and avoid recreating the removed check on restart',
      actual: [installed?.name, await readFile(f.charter, 'utf8'), await readHeartbeat(f.local)],
      expected: ['agent-heartbeat', original, undefined],
    })
  } finally {
    await f.close()
  }
})

test('each explicit Heartbeat time checks for duties on the automation’s own clock', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(idle)
  try {
    const original = await readFile(f.charter, 'utf8')
    await writeFile(f.charter, original.replace('every: 5m', 'at: ["09:00", "16:00"]\ntz: America/New_York'))
    await scheduledPass(f.local, '14:00')
    await scheduledPass(f.local, '15:00')
    await scheduledPass(f.local, '21:05')
    assert({
      given: 'morning and afternoon duties, no new documents and a five-minute late afternoon check',
      should: 'review each firing once with both the intended and actual times',
      actual: plan.mock.calls.map(([input]) => [input.reviewDuties, input.schedule]),
      expected: [
        [true, { now: new PlainDateTime('09:00', day).toString(), timeZone: 'America/New_York', target: '09:00' }],
        [true, { now: new PlainDateTime('16:05', day).toString(), timeZone: 'America/New_York', target: '16:00' }],
      ],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('agent discovery checks identity and current responsibilities before and after planning', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative')
  try {
    await f.share(fact)
    plan.mockImplementationOnce(async () => {
      await f.scan('09:01')
      await writeFile(f.profile, waitForRequest)
      return start
    })
    await f.scan('09:00')
    await writeFile(f.profile, responsibility)
    plan.mockImplementationOnce(async () => {
      await f.share('The date is not confirmed.')
      return start
    })
    await f.scan('09:05')
    await f.share(fact)
    plan.mockImplementationOnce(async () => {
      await writeFile(f.identity, '{}')
      return start
    })
    await f.scan('09:10')
    await f.scan('09:15')
    assert({
      given: 'an overlapping pass, a changed role, changed evidence and a removed agent identity',
      should: 'drop late decisions and never act on a stale role or source',
      actual: [plan.mock.calls.length, (await f.store.list()).length],
      expected: [3, 0],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('a shared document cannot create work without a cited responsibility', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue({
    ...start,
    task: { ...task, roleQuote: 'Start an unrelated campaign.' },
  })
  try {
    await f.share(fact)
    const error = await f.scan('09:00').catch((e) => e.message)
    assert({
      given: 'a real delivery and a fabricated passage from About me',
      should: 'reject the proposed work before creating a project',
      actual: [error?.includes('did not match its source'), (await f.store.list()).length],
      expected: [true, 0],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('an idle role stays quiet while unrelated evidence and explicit recurring duties have different triggers', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(idle)
  try {
    const changed = await f.share(fact)
    await writeFile(changed, 'Local edit')
    await f.scan('08:00')
    await f.scan('09:00')
    const calls = plan.mock.calls.length
    const duty = 'Prepare a short writing exercise every morning.'
    await writeFile(f.profile, duty)
    plan.mockResolvedValueOnce({
      task: { sourceId: 'profile', title: 'Morning exercise ' + day, objective: 'Draft an exercise.', quote: duty },
      summary: 'The morning exercise is due.',
    })
    await f.scan('09:05')
    await f.scan('09:10')
    f.tomorrow()
    await f.scan('08:00')
    assert({
      given: 'an edited delivery, an explicit new duty, repeated checks, then the next morning',
      should: 'ignore the edited copy, check once per day or role change and start the cited duty',
      actual: [
        calls,
        plan.mock.calls[0][0].sharedDocuments,
        plan.mock.calls.length,
        (await f.store.list()).map((w) => w.assignment?.initiativeSource),
      ],
      expected: [1, [], 3, ['profile']],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('an unsupported trigger backs off while daily planning and creation limits survive restarts', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValueOnce(start).mockResolvedValue(idle)
  try {
    await f.share('Only an idea so far.')
    const failed = await f.scan('08:00').then(
      () => false,
      () => true,
    )
    await f.scan('08:05')
    const early = plan.mock.calls.length
    for (let i = 0; i < 9; i++) {
      await f.share('Discussion ' + i)
      await f.scan('09:0' + i)
    }
    const checks = plan.mock.calls.length
    f.tomorrow()
    for (const id of ['a', 'b', 'c', 'd']) {
      await f.share(fact, id)
      plan.mockResolvedValueOnce({
        ...start,
        task: { ...task, sourceId: 'shared-' + id.repeat(16), title: 'Opening ' + id },
      })
      await f.scan('10:00')
    }
    assert({
      given: 'an unverifiable quotation, rapid edits and multiple fresh documents the following day',
      should: 'retry later and keep both daily ceilings even with a new runtime each time',
      actual: [failed, early, checks, plan.mock.calls.length, (await f.store.list()).length],
      expected: [true, 1, 8, 11, 3],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('Heartbeat and Projects have independent schedules, switches and history', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(start)
  const draft = spyOn(ai, 'draftAssignment').mockResolvedValue({ draft: fact, summary: 'Ready.', question: '' })
  const verify = spyOn(ai, 'assessAssignment').mockResolvedValue({
    satisfied: true,
    rationale: 'Opening confirmed.',
    artifactEvidence: [fact],
    sourceEvidence: [{ sourceId, quote: fact }],
    requiresExternalResult: false,
    missingInputs: [],
  })
  try {
    const { local } = f
    await f.share(fact)
    await setupWorkstreams(local.DIR_AUTOMATIONS, f.store.stateDir, day)
    const projects = await readFile(f.projects, 'utf8')
    const heartbeat = await readFile(f.charter, 'utf8')
    await writeFile(f.projects, projects.replace('status: active', 'status: paused'))
    const first = await scheduledPass(local, '09:00')
    const initial = await f.store.list()
    const stillPaused = await f.runtime().automation()
    await writeFile(f.projects, projects)
    await writeFile(f.charter, heartbeat.replace('status: active', 'status: paused'))
    await f.share(fact + ' The event is free.')
    const second = await scheduledPass(local, '09:05')
    const service = new CommandService(CommandContext.server(local, {}))
    const report = await service.run('automations:status', { verbose: false })
    assert({
      given: 'Projects paused during discovery, then Heartbeat paused while work is pending',
      should: 'queue a single assignment, draft it later and log each job separately',
      actual: [
        first.ran.map((item) => [item.name, item.outcome]),
        initial.length,
        initial[0]?.artifacts.length,
        stillPaused?.status,
        second.ran.map((item) => [item.name, item.outcome]),
        plan.mock.calls.length,
        draft.mock.calls.length,
        verify.mock.calls.length,
        (await f.store.list())[0]?.activities[0].actionVerification?.outcome,
        report.data?.rows.map((row) => [row.name, row.runs?.length]).sort(),
      ],
      expected: [
        [['heartbeat', 'acted']],
        1,
        0,
        'paused',
        [['workstreams', 'acted']],
        1,
        1,
        1,
        'accepted',
        [
          ['heartbeat', 1],
          ['workstreams', 1],
        ],
      ],
    })
  } finally {
    plan.mockRestore()
    draft.mockRestore()
    verify.mockRestore()
    await f.close()
  }
})

test('an edited Heartbeat brief drives a cited duty, and pauses or edits invalidate late decisions', async () => {
  const f = await fixture()
  const duty = 'Draft a sample announcement every Monday.'
  const decision = {
    task: { ...task, sourceId: 'heartbeat', quote: duty },
    summary: 'The weekly announcement is due.',
  }
  const plan = spyOn(ai, 'planInitiative').mockResolvedValueOnce(idle)
  try {
    const original = await readFile(f.charter, 'utf8')
    const edited = original.replace('every: 5m', 'every: 2h') + '\n' + duty
    await f.scan('08:00')
    await writeFile(f.charter, edited)
    plan.mockImplementationOnce(async () => {
      await writeFile(f.charter, edited.replace('status: active', 'status: paused'))
      return decision
    })
    await f.scan('08:10')
    await f.service()()
    const paused = await readFile(f.charter, 'utf8')
    await writeFile(f.charter, edited)
    plan.mockImplementationOnce(async () => {
      await writeFile(f.charter, original)
      return decision
    })
    await f.scan('08:15')
    const before = await f.store.list()
    await writeFile(f.charter, edited)
    plan.mockResolvedValueOnce(decision)
    const id = await f.scan('08:20')
    const [work] = await f.store.list()
    assert({
      given: 'a new duty, a pause during planning, a restart and instructions edited mid-run',
      should: 'preserve the schedule and pause, discard obsolete work, and cite the final instructions',
      actual: [
        paused === edited.replace('status: active', 'status: paused'),
        before.length,
        plan.mock.calls.length,
        String(plan.mock.calls[1][0].heartbeat).includes(duty),
        id === work?.id,
        work?.assignment?.initiativeSource,
        work?.assignment?.heartbeat?.includes(duty),
        work?.intent.includes(responsibility),
        work?.intent.includes(duty),
      ],
      expected: [true, 0, 4, true, true, 'heartbeat', true, true, true],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})

test('Run now follows the chosen automation while leaving its pause and scheduled history alone', async () => {
  const f = await fixture()
  const plan = spyOn(ai, 'planInitiative').mockResolvedValue(idle)
  try {
    const contents = (await readFile(f.charter, 'utf8')).replace('status: active', 'status: paused')
    const custom = path.join(f.local.DIR_AUTOMATIONS, 'weekly-check.md')
    const instructions = 'Look for upcoming opening dates.'
    await writeFile(custom, contents + '\n' + instructions)
    const service = new CommandService(CommandContext.server(f.local, {}))
    const result = await service.run('automations:run', { name: 'weekly-check', stamp: false })
    const status = await service.run('automations:status', { verbose: false })
    const row = status.data?.rows.find((entry) => entry.name === 'weekly-check')
    assert({
      given: 'a paused, custom-named charter and an explicit one-off run',
      should: 'use that exact brief without changing the schedule or running the other charter',
      actual: [
        result.data?.outcome,
        result.data?.message,
        plan.mock.calls.length,
        String(plan.mock.calls[0]?.[0].heartbeat).includes(instructions),
        row?.state,
        row?.runs?.length,
      ],
      expected: ['nothing', idle.summary, 1, true, 'paused', 0],
    })
  } finally {
    plan.mockRestore()
    await f.close()
  }
})
