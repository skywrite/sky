import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import * as config from '#config'
import { createMoneyStore } from '#lib/money/store.ts'
import { hash } from '#lib/outbox/files.ts'
import * as ai from '#lib/workstreams/ai.ts'
import { lastOwnerAction, openPreviews } from '#lib/workstreams/assignment.ts'
import { assignmentActions } from '#lib/workstreams/assignmentActions.ts'
import { updateProjectTodos } from '#lib/workstreams/assignmentProgress.ts'
import { acceptAssignment } from '#lib/workstreams/handoff.ts'
import { scanWorkstreams } from '#lib/workstreams/runner.ts'
import { createWorkstreamsRuntime } from '#lib/workstreams/runtime.ts'
import { setupWorkstreams } from '#lib/workstreams/setup.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { guestAssignments } from '#service/handler/agents/assignments.ts'
import { moneyRows } from '#service/handler/needsYou/money.ts'
import * as inference from '#shared/ai/sharedInference.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { AssignmentReport } from './assignments.ts'
import { runHeartbeat } from './autonomy.ts'
import * as client from './broker/client.ts'
import { broker } from './broker/dispatch.ts'
import { policy, savePolicy } from './broker/state.ts'
import { inventory, rootOf, summarize } from './folders/files.ts'
import { readOnly } from './folders/protocol.ts'
import { agentHeartbeatSetup } from './heartbeat.ts'
import { createAgentsHost, profile } from './host.ts'
import { workPolicy } from './managedGuest.ts'
import { migrateAgentState } from './migrations.ts'
import * as activity from './software/activity.ts'
import * as jobs from './terminal/jobs.ts'
import * as terminal from './terminal/mod.ts'
import { defaultWorkPolicy } from './workPolicy.ts'

const day = '2025-03-10'
const duty = 'Review each catalog screenshot. Request approval before buying anything.'
const brief = {
  name: 'Atlas',
  role: 'Catalog reviewer',
  responsibilities: [
    duty,
    '### How to work',
    'Keep the source files unchanged.',
    '### Initiative',
    'Suggest new work within this role. Wait for my go-ahead.',
    '### Approvals',
    'Bring me the result for final review.',
  ].join('\n\n'),
  personality: 'Be concise.',
  success: 'Account for each screenshot exactly once.',
}

// The old grant, failed run and browser transcript predate the build under test.
// Preserve the old journal key so retrying a mission cannot open a second session.
async function oldBatch(store: WorkstreamStore, automations: string, transcript: string) {
  const now = day + ' 08:00'
  const { id } = await acceptAssignment(
    {
      store,
      now: () => now,
      identityTime: () => now,
      setup: () => setupWorkstreams(automations, store.stateDir, day),
      planDay: async (key) => (await store.get(key))!,
    },
    { requestId: 'catalog', title: 'Review catalog', brief: duty },
  )
  const work = (await store.get(id))!
  const orders: string[] = []
  const actions = assignmentActions(store, work)
  for (const product of ['Sample-000.png', 'Sample-001.png']) {
    const proposal = await actions.purchase(
      {
        action: 'buy',
        product,
        seller: 'Example',
        url: 'https://example.org/items/' + product,
        currency: 'USD',
        quantity: 1,
        itemCents: 1000,
        shippingCents: 0,
        taxCents: 0,
      },
      new AbortController().signal,
    )
    if (!proposal.reference || proposal.state !== 'proposed') throw new Error(proposal.message)
    orders.push(proposal.reference)
  }
  updateProjectTodos(work, [
    ...orders.map((reference, index) => ({ title: 'Confirm order ' + index, done: false, blockedBy: reference })),
    { title: 'Review remaining screenshots', done: false },
  ])
  const planned = await store.put(work, work.revision)
  const objective = 'Check the first catalog listing.'
  const error = 'Pi could not finish. Check the agent’s coding model, connection and shared usage limit.'
  const saved = await store.configureSky(
    id,
    {
      ...work.sky,
      mode: 'assist',
      maxRunsPerDay: 8,
      error,
      instruction:
        'Manage this assignment within its permissions. Continue useful work independently and return a verified result. Ask for decisions when necessary.',
      actionPolicies: {
        draft: {
          ...work.sky.actionPolicies.draft,
          successCriteria:
            'The private draft or report addresses the brief and owner feedback, supports claims with evidence and invents no quotes. For local actions, document changes, verification and recovery. Approval and publication are separate.',
        },
      },
    },
    planned.revision,
  )
  const file = join(store.contentRoot, saved.path)
  const old = Document.fromMarkdown(await readFile(file, 'utf8'))
  const revision = { id: 'owner-edit', kind: 'revise', actor: 'human', at: now, summary: 'Use the full catalog.' }
  await writeFile(
    file,
    new Document(
      {
        ...old.yaml,
        history: [...saved.history, revision],
        assignment: {
          ...saved.assignment,
          progress: {
            summary: 'Proposed two orders',
            notes: 'Check every photo',
            waitForAction: orders[0],
            resumeAt: now,
          },
          profile: profile(brief),
          autonomous: false,
          autoComplete: false,
          workPolicy: {
            version: 1,
            autonomous: false,
            checkFirst: true,
            initiative: true,
            autoComplete: false,
            automaticCheckout: false,
            monitorFolders: false,
          },
        },
      },
      old.markdown,
    ).toMarkdown(),
  )
  const legacy = (await store.get(id))!
  const grant = await store.getGrant(id)
  const key = hash(JSON.stringify([id, legacy.assignment!.requestHash, revision.id]))
  await writeFile(
    join(store.stateDir, id + '.terminal.json'),
    JSON.stringify({ key, missions: [{ mission: { objective }, attempt: 0 }] }),
  )
  const job = key + '-0'
  await mkdir(join(transcript, job), { recursive: true })
  await writeFile(
    join(transcript, job, 'session.jsonl'),
    [
      {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          {
            type: 'toolCall',
            name: 'read_public_page',
            id: 'lookup',
            arguments: { url: 'https://example.org/catalog' },
          },
        ],
      },
      { role: 'toolResult', isError: false, toolCallId: 'lookup' },
      {
        role: 'assistant',
        stopReason: 'error',
        provider: 'anthropic',
        errorMessage: '403 {"error":{"message":"This operation is outside the agent’s shared model access."}}',
      },
    ]
      .map((message) => JSON.stringify({ type: 'message', message }))
      .join('\n'),
  )
  await store.putRun({
    id: 'failed-browser',
    workstreamId: id,
    status: 'failed',
    sequence: 1,
    trigger: 'scheduled',
    day,
    started: now,
    finished: now,
    error,
    summary: error,
    ownerAction: lastOwnerAction(legacy),
    sharedModels: true,
    grantRevision: grant.revision,
    terminalFailed: true,
    artifactIds: [],
  })
  await writeFile(join(store.stateDir, 'agent-migrations.json'), '{"version":2}')
  return { id, job, objective, grant, orders }
}

async function catalog(dir: string) {
  const location = join(dir, 'Catalog')
  await mkdir(location)
  for (let i = 0; i < 200; i++) {
    const bytes = await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: i, g: 40, b: 110 } } })
      .png()
      .toBuffer()
    await writeFile(join(location, 'Sample-' + String(i).padStart(3, '0') + '.png'), bytes)
  }
  const owner = join(dir, 'owner')
  const key = 'atlas'
  const local = join(owner, 'agents', key)
  const roots = { DIR_BASE: join(dir, 'notebook'), DIR_SKY_LOCAL: local, DIR_USER_DATA: join(dir, 'data') }
  await mkdir(local, { recursive: true })
  await writeFile(join(local, 'agent.json'), JSON.stringify({ ...brief, key, port: 14000, timezone: 'UTC' }))
  const host = createAgentsHost({ DIR_SKY_LOCAL: owner, agentRoots: () => roots })
  const registration = await host.withAgent(key, async (r) => r.registration)
  const state = await policy(local, registration)
  const folder = randomUUID()
  const root = await rootOf(location)
  const rows = await inventory(root, false)
  state.folders = [
    {
      ...root,
      id: folder,
      version: randomUUID(),
      name: 'Catalog',
      access: readOnly,
      members: rows.map((row) => row.identity),
      preview: summarize(rows),
      suspended: false,
    },
  ]
  state.settings.requestsPerHour = 500
  await savePolicy(local, state)
  const money = createMoneyStore({ dataDir: join(dir, 'money') })
  await money.saveAgentGrant(key, { level: 'propose' })
  const parent = broker(host, { owner, roots, key, registration, binary: '' }, undefined, undefined, money)
  return { parent, money, folder, location, roots }
}

// Exercise the real scheduler, file broker, journals, Money and Needs You. Only
// reasoning, the external research response and VM transport are deterministic.
test(
  {
    name: 'A guest upgrade finishes independent work across 200 screenshots, a failed browser and two unanswered orders',
    ignore: process.platform !== 'darwin',
    timeout: 60000,
  },
  async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'sky-batch-')))
    const transcript = join(dir, 'terminal')
    const { parent, money, folder, location, roots } = await catalog(dir)
    const guest = {
      ...config,
      ...roots,
      HEADLESS: true,
      DIR_SKY_LOCAL: join(dir, 'guest'),
      DIR_TIME: join(roots.DIR_BASE, 'time'),
      DIR_AUTOMATIONS: join(roots.DIR_BASE, 'automations'),
      DIR_STATE: join(roots.DIR_USER_DATA, 'state'),
      FILE_AUTOMATIONS_STATE: join(roots.DIR_USER_DATA, 'state/runs.json'),
    }
    const runtime = () => {
      const current = createWorkstreamsRuntime(guest)
      spyOn(current.store, 'today').mockReturnValue(day)
      return current
    }
    const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const lock = spyOn(activity, 'betweenUpdates').mockImplementation(async (run) => run())
    const ready = spyOn(inference, 'sharedModelReady').mockResolvedValue(true)
    const plan = spyOn(ai, 'planInitiative').mockResolvedValue({
      task: null,
      summary: 'The existing project covers the catalog.',
    })
    const read = jobs.legacyPublicRead
    const lookup = spyOn(jobs, 'legacyPublicRead').mockImplementation((job) => read(job, transcript))
    const close = jobs.closeJob
    const cleanup = spyOn(jobs, 'closeJob').mockImplementation((job) => close(job, transcript))
    const browser = spyOn(terminal, 'delegateToTerminalAgent').mockResolvedValue({
      outcome: 'completed',
      report: 'Found the listing.',
      checks: ['Compared the product code.'],
      evidence: ['Sample-000'],
      changes: [],
      outstanding: [],
    })
    const images: string[] = []
    const operations: string[] = []
    const request = spyOn(client, 'requestBroker').mockImplementation(async (input, _signal, _unix, turn) => {
      const result = await parent.request(turn ? { request: input, turn } : input)
      const op = input as { op: string; path: string }
      operations.push(op.op)
      if (op.op === 'folder.read' && result.image) images.push(op.path)
      return result
    })
    try {
      await mkdir(guest.DIR_SKY_LOCAL)
      await mkdir(join(guest.DIR_BASE, 'me'), { recursive: true })
      await writeFile(join(guest.DIR_BASE, 'me/about.md'), profile(brief))
      await writeFile(
        join(guest.DIR_SKY_LOCAL, 'config.jsonc'),
        JSON.stringify({ agent: { name: brief.name, role: brief.role } }),
      )
      await agentHeartbeatSetup(guest, () => brief)()
      const { store } = runtime()
      const { id, job, objective, grant, orders } = await oldBatch(store, guest.DIR_AUTOMATIONS, transcript)
      let wakes = 0
      const heartbeat = (time: string) =>
        runHeartbeat(guest, day + ' ' + time, undefined, runtime().store, {
          wakeProjects: async () => {
            wakes++
          },
        })
      const recovered = await heartbeat('08:05')
      const upgraded = (await store.get(id))!
      const migrated = await store.getGrant(id)
      assert({
        given: 'a guest with a previously migrated private-draft snapshot and a rejected public browser mission',
        should:
          'recover the original unfinished job, drop only generated defaults and leave spending subject to review',
        actual: [
          recovered.outcome,
          wakes,
          lookup.mock.calls[0]?.[0],
          migrated.mode,
          migrated.maxRunsPerDay,
          migrated.migratedFrom === grant.revision,
          workPolicy(store.agentConfigFile),
          upgraded.assignment?.retries,
          upgraded.assignment?.profile.includes('Keep the source files unchanged.'),
          upgraded.assignment?.profile.includes('Wait for my go-ahead.'),
          await migrateAgentState(runtime().store),
        ],
        expected: ['acted', 1, job, 'drive', 32, true, defaultWorkPolicy, 1, true, false, 0],
      })
      const pass = (time: string) =>
        scanWorkstreams({
          ...runtime(),
          now: day + ' ' + time,
          assignmentsOnly: true,
          limit: 5,
          draft: async (input, signal, checks) => {
            const actions = checks!.actions!
            const checkpoint = input.progress as { notes: string } | undefined
            const after = checkpoint?.notes.startsWith('Sample-') ? checkpoint.notes : undefined
            if (!after) await checks!.terminal!.delegate({ objective }, signal)
            const page = await actions.request({ op: 'folder.list', folder, after }, signal)
            if (!page.ok || !page.entries?.length) throw new Error(page.message)
            const group = page.entries.slice(0, 10)
            for (const item of group) {
              const photo = await actions.request(
                { op: 'folder.read', folder, path: item.path, version: item.version },
                signal,
              )
              if (!photo.image) throw new Error(photo.message)
              if (!after && group.indexOf(item) < 2) {
                const duplicate = await actions.purchase(
                  {
                    action: 'buy',
                    product: item.path,
                    seller: 'Example',
                    url: 'https://example.org/items/' + item.path,
                    currency: 'USD',
                    quantity: 1,
                    itemCents: 1000,
                    shippingCents: 0,
                    taxCents: 0,
                  },
                  signal,
                )
                if (duplicate.ok || duplicate.reference !== orders[group.indexOf(item)])
                  throw new Error('Lost order reservation')
              }
            }
            const more = !!page.after || page.entries.length > group.length
            const summary = 'Reviewed through ' + group.at(-1)!.path
            const todos = orders.map((reference, index) => ({
              title: 'Confirm order ' + index,
              done: false,
              blockedBy: reference,
            }))
            const report = group.map((entry) => entry.path).join('\n')
            return {
              summary,
              draft: report,
              question: '',
              todos: [...todos, { title: 'Review remaining screenshots', done: !more }],
              // The first proposed order must not hold up unrelated files, even if
              // the supervisor unnecessarily requests a hold at an earlier checkpoint.
              progress: { notes: group.at(-1)!.path, waitForAction: orders[0] },
            }
          },
        })
      const first = await pass('08:06')
      const early = await moneyRows(money)
      const midway = images.length
      const rest = [await pass('08:07'), await pass('08:08'), await pass('08:09')]
      const queued = await heartbeat('08:10')
      const idle = await pass('08:11')
      const checks = plan.mock.calls.length
      await heartbeat('08:15')
      const [work] = await store.list()
      const runs = await store.runs(work)
      const results = openPreviews(work, runs).flatMap(({ preview }) => preview.report?.split('\n') ?? [])
      const workView = guestAssignments({
        store,
        now: () => day + ' 08:15',
        setup: async () => {},
        automation: async () => ({ name: 'workstreams', status: 'active' }),
        planDay: async () => work,
        run: async () => {
          throw new Error('Viewing Work must never execute the assignment.')
        },
      })
      const view = AssignmentReport.parse(await workView.report(brief.name, id))
      const receipts = await assignmentActions(store, work).recover()
      const charges = await money.read((state) => state.orders.map((order) => order.attempts.length))
      const files = (await readdir(location)).sort()
      assert({
        given: 'bounded Projects passes, guest restarts, unchanged read-only files, and no owner reply',
        should: 'publish early, read and report every photo once, then wait cheaply on two distinct proposals',
        actual: [
          first.errors,
          ...rest.map((result) => result.errors),
          midway,
          early.length,
          browser.mock.calls.map((call) => call[3]),
          images.length,
          new Set(images).size,
          JSON.stringify(images.sort()) === JSON.stringify(files),
          results.length,
          JSON.stringify(results.sort()) === JSON.stringify(files),
          work.id,
          (await store.list()).length,
          receipts.length,
          new Set(orders).size,
          charges,
          (await moneyRows(money)).length,
          operations.filter((op) => op === 'purchasing.buy' || op === 'purchasing.purchase').length,
          view.items[0]?.waitingForAction,
          view.items[0]?.hasOpenInvitation,
          view.selected?.invitations?.length,
          view.selected?.resumeAt,
          work.assignment?.progress?.waitForAction,
          queued.outcome,
          idle.reviewed,
          plan.mock.calls.length - checks,
        ],
        expected: [
          [],
          [],
          [],
          [],
          50,
          2,
          [job],
          200,
          200,
          true,
          200,
          true,
          id,
          1,
          2,
          2,
          [0, 0],
          2,
          0,
          true,
          undefined,
          20,
          undefined,
          orders[0],
          'nothing',
          0,
          0,
        ],
      })
    } finally {
      request.mockRestore()
      browser.mockRestore()
      cleanup.mockRestore()
      lookup.mockRestore()
      plan.mockRestore()
      ready.mockRestore()
      lock.mockRestore()
      managed.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  },
)
