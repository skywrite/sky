import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { AssignmentReport } from '#lib/agents/assignments.ts'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import type { AgentLessonsDocument } from '#lib/agents/lessons.ts'
import { agentKey, pressRelations } from '#lib/agents/types.ts'
import { assert, test } from '#test'
import { compatibleProgress, createAgentRoutes } from './mod.ts'

const rev = 'a'.repeat(64)
const steerRev = 'b'.repeat(64)
const sampleRev = 'c'.repeat(64)

test('Guest request times require a host that can read them', () => {
  const at = '2026-01-13 07:10'
  function times(query: Record<string, string>) {
    const raw = fullReport()
    raw.items[0].requestAtUTC = at
    raw.selected!.requestAtUTC = at
    compatibleProgress(raw, query)
    const parsed = AssignmentReport.parse(raw)
    return [parsed.items[0].requestAtUTC, parsed.selected?.requestAtUTC]
  }
  assert({
    given: 'a legacy host and an updated host asking the same guest for open requests',
    should: 'send the time only to the host that requested it',
    actual: [times({}), times({ requestTimes: '1' })],
    expected: [
      [undefined, undefined],
      [at, at],
    ],
  })
})

test('Only a host requesting categories receives them on the list, details and saved sample', () => {
  const categories = (flag?: string) => {
    const raw = fullReport()
    raw.items[0].requestCategory = 'decision'
    raw.selected!.requestCategory = 'decision'
    raw.selected!.preview!.category = 'decision'
    compatibleProgress(raw, {
      progress: '1',
      completion: '1',
      visibility: '1',
      decisions: '1',
      reports: '1',
      ...(flag && { categories: flag }),
    })
    const parsed = AssignmentReport.parse(raw)
    return [parsed.items[0].requestCategory, parsed.selected?.requestCategory, parsed.selected?.preview?.category]
  }
  assert({
    given: 'a current guest and hosts on both sides of the update',
    should: 'preserve strict assignment protocols without changing saved samples',
    actual: [categories(), categories('1')],
    expected: [
      [undefined, undefined, undefined],
      ['decision', 'decision', 'decision'],
    ],
  })
})

function fullReport(): AssignmentReport {
  const policy = {
    version: 2 as const,
    initiative: true,
    checkFirst: false,
    autoComplete: true,
    automaticCheckout: false,
    monitorFolders: false,
  }
  return {
    protocol: 1,
    agent: 'atlas',
    items: [
      {
        id: 'work-1',
        revision: rev,
        title: 'Catalog check',
        status: 'completed',
        summary: 'Finished all items.',
        resumeAt: '2026-01-13 10:00',
        awaitingGoAhead: true,
        hasOpenInvitation: true,
      },
      {
        id: 'work-2',
        revision: rev,
        title: 'Summary draft',
        status: 'queued',
        summary: 'Queued next.',
        resumeAt: '2026-01-13 10:15',
        hasOpenInvitation: true,
      },
    ],
    selected: {
      id: 'work-1',
      revision: rev,
      title: 'Catalog check',
      status: 'completed',
      summary: 'Finished all items.',
      resumeAt: '2026-01-13 10:00',
      awaitingGoAhead: true,
      hasOpenInvitation: true,
      brief: 'Review the catalog items.',
      feedback: 'Check dimensions.',
      draft: 'Final report text.',
      steeringRevision: steerRev,
      preview: {
        summary: 'Checked two items.',
        question: 'q'.repeat(500),
        report: 'r'.repeat(13000),
      },
      policy,
      invitations: [{ revision: sampleRev, summary: 'Checked two items.' }],
      choices: [{ index: 0, choice: 'research' }],
      products: [
        {
          name: 'Atlas lamp',
          folder: 'Samples',
          photo: 'lamp.jpg',
          seller: 'Example Studio',
          price: '$45',
          match: 'Exact',
          concern: '',
          recommendation: 'Research',
        },
      ],
      todos: [
        { title: 'Check catalog', done: true },
        { title: 'Confirm pricing', done: false, blockedBy: 'owner' },
      ],
      attemptCount: 3,
      runStartedAt: '2026-01-13 09:45',
      verificationReasons: ['Missing citation for item 2.'],
    },
  }
}

test('compatibleProgress() strips newer fields and maps completed to paused for legacy callers', () => {
  const legacy = fullReport()
  compatibleProgress(legacy, {})
  const parsed = AssignmentReport.parse(legacy)
  assert({
    given: 'a legacy caller omitting all feature query flags',
    should: 'map completed to paused and strip all progress, decision, and visibility fields cleanly',
    actual: {
      itemStatuses: parsed.items.map((item) => item.status),
      itemSummary: parsed.items[0]?.summary,
      itemKeys: Object.keys(parsed.items[0]!).sort(),
      selectedStatus: parsed.selected?.status,
      selectedKeys: Object.keys(parsed.selected!).sort(),
    },
    expected: {
      itemStatuses: ['paused', 'queued'],
      itemSummary: 'Completed and verified. Update Sky to see the completed status.',
      itemKeys: ['id', 'revision', 'status', 'summary', 'title'],
      selectedStatus: 'paused',
      selectedKeys: ['brief', 'draft', 'feedback', 'id', 'revision', 'status', 'summary', 'title'],
    },
  })
})

test('compatibleProgress() honors progress=1 without reports=1, decisions=1, or completion=1', () => {
  const report = fullReport()
  compatibleProgress(report, { progress: '1' })
  const parsed = AssignmentReport.parse(report)
  assert({
    given: 'a caller sending only progress=1',
    should:
      'keep resumeAt, steeringRevision, and preview summary while stripping reports, long questions, and decision/visibility fields',
    actual: {
      itemStatus: parsed.items[0]?.status,
      itemResumeAt: parsed.items[0]?.resumeAt,
      itemAwaiting: parsed.items[0]?.awaitingGoAhead,
      itemInvitation: parsed.items[0]?.hasOpenInvitation,
      steeringRevision: parsed.selected?.steeringRevision,
      preview: parsed.selected?.preview,
      todos: parsed.selected?.todos,
      attemptCount: parsed.selected?.attemptCount,
      runStartedAt: parsed.selected?.runStartedAt,
      verificationReasons: parsed.selected?.verificationReasons,
      policy: parsed.selected?.policy,
    },
    expected: {
      itemStatus: 'paused',
      itemResumeAt: '2026-01-13 10:00',
      itemAwaiting: undefined,
      itemInvitation: undefined,
      steeringRevision: steerRev,
      preview: { summary: 'Checked two items.' },
      todos: undefined,
      attemptCount: undefined,
      runStartedAt: undefined,
      verificationReasons: undefined,
      policy: undefined,
    },
  })

  const shortQuestion = fullReport()
  shortQuestion.selected!.preview!.question = 'Which item first?'
  compatibleProgress(shortQuestion, { progress: '1' })
  assert({
    given: 'a progress=1 caller with a short preview question',
    should: 'preserve questions up to 400 characters',
    actual: shortQuestion.selected?.preview?.question,
    expected: 'Which item first?',
  })
})

test('compatibleProgress() honors reports=1 without decisions=1 and caps preview.report at 12,000 chars', () => {
  const longReport = fullReport()
  compatibleProgress(longReport, { progress: '1', reports: '1' })
  const shortReport = fullReport()
  shortReport.selected!.preview!.report = 'r'.repeat(12000)
  compatibleProgress(shortReport, { progress: '1', reports: '1' })
  assert({
    given: 'callers sending progress=1&reports=1 without decisions=1',
    should: 'strip reports over 12,000 chars, preserve shorter reports, and strip decision and new visibility fields',
    actual: [
      longReport.selected?.preview?.report,
      shortReport.selected?.preview?.report?.length,
      shortReport.selected?.todos,
      shortReport.selected?.attemptCount,
      shortReport.selected?.verificationReasons,
      shortReport.items[0]?.hasOpenInvitation,
    ],
    expected: [undefined, 12000, undefined, undefined, undefined, undefined],
  })
})

test('compatibleProgress() strips the 6 new visibility fields for prior-release hosts sending decisions=1 without visibility=1', () => {
  const prior = fullReport()
  compatibleProgress(prior, { completion: '1', progress: '1', decisions: '1', reports: '1' })
  const parsed = AssignmentReport.parse(prior)
  assert({
    given: 'a prior-release host sending completion=1, progress=1, decisions=1, reports=1 without visibility=1',
    should:
      'strip all 6 new visibility fields while preserving completed status, selected.awaitingGoAhead, policy, and >12k preview.report',
    actual: {
      itemStatus: parsed.items[0]?.status,
      itemAwaiting: parsed.items[0]?.awaitingGoAhead,
      itemInvitation: parsed.items[0]?.hasOpenInvitation,
      selectedStatus: parsed.selected?.status,
      selectedAwaiting: parsed.selected?.awaitingGoAhead,
      selectedInvitation: parsed.selected?.hasOpenInvitation,
      selectedPolicy: Boolean(parsed.selected?.policy),
      reportLength: parsed.selected?.preview?.report?.length,
      todos: parsed.selected?.todos,
      attemptCount: parsed.selected?.attemptCount,
      runStartedAt: parsed.selected?.runStartedAt,
      verificationReasons: parsed.selected?.verificationReasons,
    },
    expected: {
      itemStatus: 'completed',
      itemAwaiting: undefined,
      itemInvitation: undefined,
      selectedStatus: 'completed',
      selectedAwaiting: true,
      selectedInvitation: undefined,
      selectedPolicy: true,
      reportLength: 13000,
      todos: undefined,
      attemptCount: undefined,
      runStartedAt: undefined,
      verificationReasons: undefined,
    },
  })
})

test('compatibleProgress() preserves all fields when visibility=1 is sent alongside the other flags', () => {
  const modern = fullReport()
  compatibleProgress(modern, { completion: '1', progress: '1', decisions: '1', reports: '1', visibility: '1' })
  const parsed = AssignmentReport.parse(modern)
  assert({
    given: 'a current caller sending completion=1, progress=1, decisions=1, reports=1, and visibility=1',
    should: 'preserve completed status, large preview reports, and all new summary and detail visibility fields',
    actual: {
      itemStatus: parsed.items[0]?.status,
      itemAwaiting: parsed.items[0]?.awaitingGoAhead,
      itemInvitation: parsed.items[0]?.hasOpenInvitation,
      selectedStatus: parsed.selected?.status,
      selectedAwaiting: parsed.selected?.awaitingGoAhead,
      selectedInvitation: parsed.selected?.hasOpenInvitation,
      reportLength: parsed.selected?.preview?.report?.length,
      todos: parsed.selected?.todos,
      attemptCount: parsed.selected?.attemptCount,
      runStartedAt: parsed.selected?.runStartedAt,
      verificationReasons: parsed.selected?.verificationReasons,
    },
    expected: {
      itemStatus: 'completed',
      itemAwaiting: true,
      itemInvitation: true,
      selectedStatus: 'completed',
      selectedAwaiting: true,
      selectedInvitation: true,
      reportLength: 13000,
      todos: [
        { title: 'Check catalog', done: true },
        { title: 'Confirm pricing', done: false, blockedBy: 'owner' },
      ],
      attemptCount: 3,
      runStartedAt: '2026-01-13 09:45',
      verificationReasons: ['Missing citation for item 2.'],
    },
  })
})

test('POST /agents/_api/ keeps explicit-opt-in defaults when setup is omitted', async () => {
  const setups: unknown[] = []
  const host = {
    identity: () => undefined,
    requireOwner: () => {},
    create: async (brief: { name: string }, setup?: unknown) => {
      setups.push(setup)
      return { key: agentKey(brief.name), waitForSetup: async () => {} }
    },
  } as unknown as AgentsHost
  const app = createAgentRoutes(host, '/tmp/sky-agent-mod-test', {
    trashDir: '/tmp/sky-agent-mod-trash',
    removeAgent: async () => {},
  })
  const res = await app.request('http://localhost/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pressRelations),
  })
  assert({
    given: 'a raw programmatic POST without setup.workPolicy or setup.models',
    should: 'accept the brief without synthesizing autonomous policy or shared-model opt-in',
    actual: [res.status, setups],
    expected: [202, [undefined]],
  })
})

test('GET and POST /:key/lessons support owner view, add, edit, retire, restore, and conflict/origin checks', async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-agent-lessons-route-')))
  try {
    const local = path.join(dir, 'runtime')
    const host = createAgentsHost(
      {
        DIR_SKY_LOCAL: local,
        TIMEZONE: 'UTC',
        agentRoots: (key: string) => ({
          DIR_BASE: path.join(dir, 'notes', 'agents', key),
          DIR_USER_DATA: path.join(dir, 'data', 'agents', key),
          DIR_SKY_LOCAL: path.join(local, 'agents', key),
        }),
      },
      {
        findSmolvm: async () => '/mock/smolvm',
        lifecycle: () => ({
          status: async () => null,
          start: async (input) => ({ status: 'running' as const, id: 'job-1', input, owner: 1 }),
          wait: async () => {},
        }),
        machine: () => ({ inspect: async () => undefined, command: async () => '', install: async () => {} }),
        health: async () => null,
      },
      async () => false,
    )
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const [{ registration }] = (await host.list()).agents
    const app = createAgentRoutes(host, path.join(dir, 'sessions'), {
      trashDir: path.join(dir, 'trash'),
      removeAgent: async () => {},
    })

    const initialRes = await app.request(`http://localhost/${key}/lessons`)
    const initial = (await initialRes.json()) as AgentLessonsDocument

    const post = (body: unknown, origin = 'http://localhost') =>
      app.request(`http://localhost/${key}/lessons`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

    const addedRes = await post({
      action: 'add',
      registration,
      expectedRevision: initial.revision,
      lesson: 'Always start recaps with key numbers.',
    })
    const added = (await addedRes.json()) as AgentLessonsDocument
    const id = added.lessons[0]!.id

    const editedRes = await post({
      action: 'edit',
      registration,
      expectedRevision: added.revision,
      id,
      lesson: 'Always start recaps with headline metrics.',
    })
    const edited = (await editedRes.json()) as AgentLessonsDocument

    const retiredRes = await post({
      action: 'retire',
      registration,
      expectedRevision: edited.revision,
      id,
      active: false,
    })
    const retired = (await retiredRes.json()) as AgentLessonsDocument

    const staleRes = await post({
      action: 'retire',
      registration,
      expectedRevision: edited.revision,
      id,
      active: true,
    })

    const restoredRes = await post({
      action: 'retire',
      registration,
      expectedRevision: retired.revision,
      id,
      active: true,
    })
    const restored = (await restoredRes.json()) as AgentLessonsDocument

    const foreignRes = await post(
      { action: 'add', registration, expectedRevision: restored.revision, lesson: 'Cross origin' },
      'https://example.org',
    )
    const invalidRes = await post({ action: 'add', registration, expectedRevision: restored.revision, lesson: '' })

    assert({
      given:
        'owner lessons API requests for view, add, edit, retire, stale conflict, restore, cross-origin, and invalid input',
      should: 'persist edits atomically, enforce optimistic revisions, and reject cross-origin or invalid payloads',
      actual: [
        initialRes.status,
        initial.lessons.length,
        addedRes.status,
        editedRes.status,
        edited.lessons[0]?.lesson,
        retiredRes.status,
        retired.lessons[0]?.active,
        staleRes.status,
        restoredRes.status,
        restored.lessons[0]?.active,
        foreignRes.status,
        invalidRes.status,
      ],
      expected: [200, 0, 200, 200, 'Always start recaps with headline metrics.', 200, false, 409, 200, true, 403, 400],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
