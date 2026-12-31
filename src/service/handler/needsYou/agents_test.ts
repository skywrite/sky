import { spyOn } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssignmentReport } from '#lib/agents/assignments.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { Entry as SoftwareEntry, SoftwareReport } from '#lib/agents/software/policy.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import * as bridge from '../agents/bridge.ts'
import { agentRows as waitingAgentRows } from '../waitingOn/agents.ts'
import { agentRows, createAgentWork, createAgentAsk } from './agents.ts'
import { NOW } from './testHelpers.ts'

const rev = 'a'.repeat(64)

function sampleAgent(overrides: Partial<AgentSummary> = {}): AgentSummary {
  return {
    key: 'atlas',
    name: 'Atlas',
    role: 'Researcher',
    responsibilities: 'Research synthetic topics.',
    success: 'Deliver clear summaries.',
    personality: 'Direct.',
    registration: 'reg-1',
    port: 19001,
    timezone: 'UTC',
    status: 'running',
    message: 'Ready',
    ...overrides,
  }
}

test('Agent requests show when they arrived and what happened to a proposed change', () => {
  const common = {
    projectName: 'Sky',
    project: 'sky',
    kind: 'code-review',
    title: 'Fix a bug',
    reviewing: true,
    receivedAt: NOW.epochMilliseconds,
  } as const
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      {
        id: 'answer',
        revision: rev,
        title: 'Question',
        status: 'waiting',
        summary: 'Which chart?',
        requestAtUTC: '2026-01-13 03:16',
      },
      { id: '2026-01-11_11-25-30_Atlas', revision: rev, title: 'Draft', status: 'review', summary: 'Prepared' },
    ],
  }
  const rows = agentRows(sampleAgent(), { assignments, pending: [] }, NOW, [
    { ...common, version: 'p1', stage: 'final', recommendation: 'blocked' },
    { ...common, version: 'p2', stage: 'verified', recommendation: 'ready' },
  ])
  assert({
    given: 'a blocked recommendation, a verified application and two generations of guest questions',
    should: 'show the outcome, date the requests independently and identify a creation-time fallback',
    actual: [rows.slice(0, 2).map((row) => row.prompt?.context), rows.map((row) => row.time)],
    expected: [
      ['Codex review blocked · no changes applied', 'Applied locally · checks passed'],
      [
        { label: 'Received', at: '2026-01-13 09:41' },
        { label: 'Received', at: '2026-01-13 09:41' },
        { label: 'Requested', at: '2026-01-12 21:16' },
        { label: 'Work created', at: '2026-01-11 11:25' },
      ],
    ],
  })
})

test('A withdrawn request leaves Needs You without hiding other requests or reappearing as a maintenance alert', () => {
  const agent = sampleAgent({
    maintenance: [
      { id: 'old', workId: 'repair', at: 1, state: 'decision', message: 'Inspect a setting.' },
      { id: 'blocked', workId: 'report', at: 2, state: 'blocked', message: 'Check the worker.' },
      { id: 'other', at: 3, state: 'blocked', message: 'A different problem.' },
    ],
  })
  const withdrawn = { revision: rev, title: 'Repair', status: 'withdrawn', summary: 'No help needed.' } as const
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      { ...withdrawn, id: 'repair', investigation: true },
      { ...withdrawn, id: 'report', investigation: true },
      { ...withdrawn, id: 'draft', hasOpenInvitation: true, openQuestion: 'Which chart?' },
      { id: 'plan', revision: rev, title: 'Plan', status: 'waiting', summary: 'Start?', awaitingGoAhead: true },
    ],
  }
  assert({
    given: 'withdrawn requests with matching maintenance records and independent open questions',
    should: 'keep the other invitation, approval and unrelated alert',
    actual: agentRows(agent, { assignments, pending: [] }, NOW).map((row) => row.id),
    expected: ['invitation:atlas:draft', 'assignment:atlas:plan', 'update:atlas:other'],
  })
})

test('Agent categories and maintenance refer to the decision the owner can actually make', () => {
  const agent = sampleAgent({
    maintenance: [{ id: 'notice', workId: 'repair', at: 1, state: 'decision', message: 'Inspect a setting.' }],
  })
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      { id: 'repair', revision: rev, title: 'Repair', status: 'waiting', summary: 'The setting is missing.' },
      {
        id: 'choice',
        revision: rev,
        title: 'Choose',
        status: 'queued',
        summary: 'Working.',
        hasOpenInvitation: true,
        openQuestion: 'Which size?',
        requestCategory: 'decision',
      },
      { id: 'ask', revision: rev, title: 'Lookup', status: 'waiting', summary: 'Which address?' },
      { id: 'approve', revision: rev, title: 'Plan', status: 'waiting', summary: 'Start?', awaitingGoAhead: true },
    ],
  }
  const rows = agentRows(agent, { assignments, pending: [] }, NOW, [
    { version: 'patch', projectName: 'Sky', project: 'sky', kind: 'code-review', title: 'Fix a bug', reviewing: false },
  ])
  const offline = agentRows(agent, null, NOW)
  assignments.items[0].status = 'completed'
  const settled = agentRows(agent, { assignments, pending: [] }, NOW)
  assert({
    given: 'one repair reported by both maintenance and Work, a choice, a question, a hold and a proposed patch',
    should:
      'show one actionable row per request, keep the precise fallback when offline and drop a stale alert after completion',
    actual: [
      rows.map((r) => r.requestCategory),
      offline.length,
      offline[0].prompt?.text,
      offline[0].type === 'page' && offline[0].href,
      settled.length,
    ],
    expected: [
      ['improvement', 'problem', 'decision', 'question', 'approval'],
      1,
      'Inspect a setting.',
      '/agents/atlas/work/repair',
      3,
    ],
  })
})

test('Repair reports keep their review action alongside other problems', () => {
  const common = { title: 'Investigation', status: 'review', revision: rev, summary: 'Review the report.' } as const
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      { ...common, id: 'health', requestCategory: 'problem' },
      { ...common, id: 'maintenance', requestCategory: 'approval' },
      { ...common, id: 'draft', requestCategory: 'approval' },
    ],
  }
  const agent = sampleAgent({
    maintenance: [{ id: 'notice', workId: 'maintenance', at: 1, state: 'decision', message: 'Review the repair.' }],
  })
  assert({
    given: 'a health report, a maintenance report and an ordinary draft',
    should: 'separate the repairs from approvals and keep one review action for each',
    actual: agentRows(agent, { assignments, pending: [] }, NOW).map((r) => [r.requestCategory, r.kind]),
    expected: [
      ['problem', 'review'],
      ['problem', 'review'],
      ['approval', 'review'],
    ],
  })
})

test('An exhausted assignment is visible once and keeps its own unanswered question', () => {
  const item = {
    title: 'Atlas',
    summary: 'Progress',
    revision: rev,
    status: 'queued' as const,
    dailyLimit: { used: 4, limit: 4, resetOn: '2026-02-01', revision: rev },
  }
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      { ...item, id: 'plain' },
      { ...item, id: 'view', hasOpenInvitation: true, hasView: true, openQuestion: 'Which next?' },
      { ...item, id: 'text', hasOpenInvitation: true, openQuestion: 'Which source?' },
    ],
  }
  const rows = agentRows(sampleAgent(), { assignments, pending: [] }, NOW)
  assert({
    given: 'a full daily allowance with and without existing invitations',
    should: 'show a single blocked row per project and keep both answer routes',
    actual: rows.map((row) => [
      row.type,
      row.requestState,
      row.requestCategory,
      row.limit?.id,
      row.limit?.dailyLimit?.limit,
    ]),
    expected: [
      ['page', 'blocked', 'problem', 'plain', 4],
      ['assignment', 'blocked', 'question', 'view', 4],
      ['page', 'blocked', 'question', 'text', 4],
    ],
  })
})

test('The state of each request follows the work, independent of its deadline or category', () => {
  const item = { title: 'Atlas', summary: 'Update', revision: rev }
  const due = NOW.plainDateTime.plainDate.ymd
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      { ...item, id: 'stopped', status: 'failed' },
      { ...item, id: 'wait', status: 'waiting', requestCategory: 'decision' },
      { ...item, id: 'working', status: 'working', requestCategory: 'decision', hasOpenInvitation: true, due },
      { ...item, id: 'done', status: 'completed', hasOpenInvitation: true },
      { ...item, id: 'draft', status: 'review', due },
    ],
  }
  const review = {
    version: 'sample',
    projectName: 'Sky',
    project: 'sky' as const,
    kind: 'code-review' as const,
    title: 'Handle a slow startup',
    reviewing: true,
  }
  const rows = agentRows(sampleAgent(), { assignments, pending: [] }, NOW, [
    { ...review, stage: 'waiting' },
    { ...review, version: 'second', stage: 'approval' },
    { ...review, version: 'third', stage: 'verified' },
  ])
  assert({
    given: 'Codex waiting for the agent or the owner, failures, decisions, optional input and a finished draft',
    should: 'only flag holds on the owner, even when continuing or finished work is due today',
    actual: rows.map((r) => [r.requestCategory, r.requestState, r.urgent]),
    expected: [
      ['improvement', 'continuing', false],
      ['improvement', 'blocked', false],
      ['improvement', 'finished', false],
      ['problem', 'blocked', false],
      ['decision', 'blocked', false],
      ['decision', 'continuing', true],
      ['question', 'finished', false],
      ['approval', 'finished', true],
    ],
  })
})

test('agentRows() surfaces awaitingGoAhead, share_progress invitations, blocked maintenance, and software reviews', () => {
  const agent = sampleAgent({
    maintenance: [
      { id: 'm-check', at: 1, state: 'checking', message: 'Checking...' },
      { id: 'm-ok', at: 2, state: 'verified', message: 'All good.' },
      { id: 'm-dec', at: 3, state: 'decision', message: 'Choose option.' },
      { id: 'm-blk', at: 4, state: 'blocked', message: 'Disk full.' },
    ],
  })
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      {
        id: 'go-ahead',
        revision: rev,
        title: 'Vendor comparison',
        status: 'waiting',
        summary: 'Proposed approach...',
        awaitingGoAhead: true,
        hasOpenInvitation: true,
      },
      {
        id: 'plain-question',
        revision: rev,
        title: 'Office budget',
        status: 'waiting',
        summary: 'Which quarter?',
      },
      {
        id: 'working-invite',
        revision: rev,
        title: 'Desk catalog',
        status: 'working',
        summary: 'Checked 2 items.',
        hasOpenInvitation: true,
        openQuestion: 'Which finish should I compare?',
      },
      {
        id: 'queued-invite',
        revision: rev,
        title: 'Chair catalog',
        status: 'queued',
        summary: 'Waiting for next check.',
        hasOpenInvitation: true,
      },
      {
        id: 'completed-invite',
        revision: rev,
        title: 'Lamp catalog',
        status: 'completed',
        summary: 'All items checked.',
        hasOpenInvitation: true,
      },
      {
        id: 'working-quiet',
        revision: rev,
        title: 'Background sync',
        status: 'working',
        summary: 'Running silently.',
      },
    ],
  }
  const softwareReviews: SoftwareEntry[] = [
    {
      id: 'sw-1',
      at: 100,
      kind: 'install',
      packages: ['ripgrep', 'jq'],
      changes: [{ name: 'ripgrep', version: '14.0' }],
      status: 'review',
      message: 'Needs approval.',
    },
    {
      id: 'sw-2',
      at: 200,
      kind: 'security',
      packages: [],
      changes: [{ name: 'openssl', version: '3.0.2', previous: '3.0.1' }],
      status: 'review',
      message: 'Review security update.',
    },
  ]

  const rows = agentRows(agent, { assignments, pending: [] }, NOW, [], softwareReviews)
  assert({
    given:
      'held approach, ordinary question, working/queued/completed invitations, software reviews, and decision/blocked maintenance',
    should:
      'surface every actionable row with accurate kind, urgency, sentence, and link without duplicating waiting invitations',
    actual: rows.map((row) => [
      row.id,
      row.kind,
      row.type,
      row.urgent,
      row.line.text,
      'href' in row ? row.href : undefined,
    ]),
    expected: [
      [
        'assignment:atlas:go-ahead',
        'review',
        'assignment',
        false,
        'Atlas wants to confirm the approach for “Vendor comparison”.',
        '/agents/atlas/work/go-ahead',
      ],
      [
        'assignment:atlas:plain-question',
        'direction',
        'assignment',
        false,
        'Atlas asks about “Office budget”. Which quarter?',
        '/agents/atlas/work/plain-question',
      ],
      [
        'invitation:atlas:working-invite',
        'direction',
        'page',
        false,
        'Atlas asks about “Desk catalog”. Which finish should I compare?',
        '/agents/atlas/work/working-invite',
      ],
      [
        'invitation:atlas:queued-invite',
        'direction',
        'page',
        false,
        'Atlas has a question about “Chair catalog”.',
        '/agents/atlas/work/queued-invite',
      ],
      [
        'invitation:atlas:completed-invite',
        'direction',
        'page',
        false,
        'Atlas has a question about “Lamp catalog”.',
        '/agents/atlas/work/completed-invite',
      ],
      [
        'software:atlas:sw-1',
        'review',
        'page',
        false,
        'Atlas needs your approval to install ripgrep, jq.',
        '/agents/atlas/settings/software',
      ],
      [
        'software:atlas:sw-2',
        'review',
        'page',
        false,
        'Atlas needs your approval to install security updates.',
        '/agents/atlas/settings/software',
      ],
      [
        'update:atlas:m-dec',
        'direction',
        'page',
        false,
        'Atlas needs your answer to finish its update.',
        '/agents/atlas/settings/software',
      ],
      [
        'update:atlas:m-blk',
        'direction',
        'page',
        false,
        'Atlas needs your attention on a blocked maintenance issue.',
        '/agents/atlas/settings/software',
      ],
    ],
  })
})

test('agentRows() shows the reason for a failed assignment in the request itself', () => {
  const assignments: AssignmentReport = {
    agent: 'atlas',
    protocol: 1,
    items: [
      {
        id: 'availability',
        revision: rev,
        status: 'failed',
        title: 'Compare schedules',
        summary: 'Calendar unavailable.\nReconnect it before retrying.',
      },
    ],
  }
  const [row] = agentRows(sampleAgent(), { assignments, pending: [] }, NOW)
  assert({
    given: 'a stopped assignment with a recovery step',
    should: 'show the affected assignment and the recovery step on both surfaces',
    actual: row?.prompt,
    expected: {
      context: 'Couldn’t finish “Compare schedules”',
      text: 'Calendar unavailable. Reconnect it before retrying.',
    },
  })
})

test('createAgentWork() queries host.software.profile and filters already-reviewed software entries', async () => {
  const agent = sampleAgent()
  const softwareReport: SoftwareReport = {
    registration: 'reg-1',
    settings: { install: 'ask', maintenance: true },
    connected: true,
    history: [
      {
        id: 'sw-pending',
        at: 300,
        kind: 'install',
        packages: ['graphviz'],
        changes: [],
        status: 'review',
        message: 'Needs approval.',
      },
      {
        id: 'sw-approved-decision',
        at: 200,
        kind: 'install',
        packages: ['fd-find'],
        changes: [],
        status: 'complete',
        message: 'Installed.',
        reviewed: 'sw-old-review',
      },
      {
        id: 'sw-old-review',
        at: 100,
        kind: 'install',
        packages: ['fd-find'],
        changes: [],
        status: 'review',
        message: 'Old review.',
      },
    ],
  }
  const host = {
    list: async () => ({ agents: [agent], available: true, timezone: 'UTC' }),
    software: {
      profile: async () => softwareReport,
    },
  } as unknown as AgentsHost
  const work = createAgentWork(host, async () => ({ assignments: null, pending: [] }))
  const rows = await work(NOW, [])
  assert({
    given: 'software history with one pending review and one already-resolved review',
    should: 'surface only the pending review linking to Software settings',
    actual: rows.map((row) => [row.id, row.line.text, 'href' in row ? row.href : undefined]),
    expected: [
      [
        'software:atlas:sw-pending',
        'Atlas needs your approval to install graphviz.',
        '/agents/atlas/settings/software',
      ],
    ],
  })
})

test('waitingOn agentRows() includes assignment summary in note and resumeAt in facts', () => {
  const agent = sampleAgent()
  const report: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      {
        id: 'desk',
        revision: rev,
        title: 'Desk comparison',
        status: 'queued',
        summary: 'Checked 3 of 5 listings.',
        resumeAt: '2026-01-13 15:30',
        due: '2026-01-14',
      },
      {
        id: 'capped',
        revision: rev,
        title: 'Atlas',
        status: 'queued',
        summary: 'Working on the second chapter.',
        scheduleNote: 'Daily limit reached.',
      },
      {
        id: 'chair',
        revision: rev,
        title: 'Chair specs',
        status: 'working',
        summary: 'Comparing dimensions.',
      },
    ],
  }
  const localNow = new ZonedDateTime('2026-01-13 10:00', 'America/New_York')
  const rows = waitingAgentRows(agent, report, localNow)
  assert({
    given: 'queued work with summary and resumeAt plus active work without resumeAt',
    should: 'populate note with summary and convert resumeAt into a local-time fact',
    actual: rows.map((row) => [row.id, row.note, row.facts]),
    expected: [
      [
        'assignment:atlas:desk',
        'Checked 3 of 5 listings.',
        [{ says: 'Next check', words: 'Scheduled to continue', notes: true, when: '10:30' }],
      ],
      ['assignment:atlas:chair', 'Comparing dimensions.', []],
    ],
  })
})

test('Questions survive VM and service restarts but never cross registrations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-requests-'))
  const host = {} as AgentsHost
  const agent = sampleAgent()
  const paused = sampleAgent({ status: 'stopped' })
  const report: AssignmentReport = {
    protocol: 1,
    agent: agent.key,
    items: [
      {
        id: 'atlas',
        title: 'Atlas',
        revision: rev,
        status: 'working',
        summary: 'Preparing a draft.',
        hasOpenInvitation: true,
        invitationRevision: 'b'.repeat(64),
        openQuestion: 'Include a glossary?',
      },
    ],
  }
  const fetch = spyOn(bridge, 'agentRequest').mockResolvedValue(report)
  try {
    await createAgentAsk(host, dir)(agent)
    const read = createAgentAsk(host, dir)
    const restored = await read(paused)
    const unrelated = await read({ ...paused, registration: 'reg-2' })
    fetch.mockResolvedValue({ ...report, items: [] })
    await read(agent)
    const cleared = await createAgentAsk(host, dir)(paused)
    assert({
      given: 'a previously verified request, an offline guest and a later verified empty report',
      should: 'preserve the exact question until resolved and isolate a replacement VM',
      actual: [
        restored?.incomplete,
        restored?.assignments?.items[0]?.openQuestion,
        unrelated,
        cleared?.assignments?.items,
      ],
      expected: [true, 'Include a glossary?', null, []],
    })
  } finally {
    fetch.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})

test('Incidental progress and failed diagnostics do not replace a human question', () => {
  const report: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      {
        id: 'atlas',
        title: 'Atlas',
        revision: rev,
        status: 'working',
        summary: 'Preparing a draft.',
        hasOpenInvitation: true,
        invitationRevision: 'b'.repeat(64),
        openQuestion: 'Include a glossary?',
      },
      {
        id: 'repair',
        title: 'Review',
        revision: rev,
        status: 'failed',
        summary: 'Still investigating.',
        investigation: true,
      },
      {
        id: 'decision',
        title: 'Repair',
        revision: rev,
        status: 'waiting',
        summary: 'Which setting?',
        investigation: true,
      },
    ],
  }
  const rows = () =>
    agentRows(sampleAgent(), { assignments: report, pending: [] }, NOW).map((it) => [it.id, it.version])
  const initial = rows()
  report.items[0]!.status = 'failed'
  report.items[0]!.revision = 'c'.repeat(64)
  assert({
    given: 'one open invitation, a failed diagnostic and a real question from a repair',
    should: 'keep the invitation stable when the work fails and retain explicit repair decisions',
    actual: [initial, rows()],
    expected: Array(2).fill([
      ['invitation:atlas:atlas', 'b'.repeat(64)],
      ['assignment:atlas:decision', rev],
    ]),
  })
})

test('Only a matching app target opens from a question', () => {
  const requestApp = { slug: 'atlas-preview', focus: 'proof:1' }
  const entry = {
    revision: rev,
    title: 'Proof review',
    status: 'queued' as const,
    summary: 'Ready',
    hasOpenInvitation: true,
    requestCategory: 'decision' as const,
    openQuestion: 'Keep this proof?',
    requestApp,
    apps: [{ slug: requestApp.slug, title: 'Proofs', revision: rev, updatedAt: '2030-01-01' }],
  }
  const assignments: AssignmentReport = {
    protocol: 1,
    agent: 'atlas',
    items: [
      { ...entry, id: 'matching' },
      { ...entry, id: 'missing', apps: undefined },
      { ...entry, id: 'plain', requestApp: undefined },
      { ...entry, id: 'review', status: 'review' },
      { ...entry, id: 'held', status: 'waiting', awaitingGoAhead: true },
      { ...entry, id: 'issue', status: 'waiting', requestCategory: 'problem' },
      { ...entry, id: 'active', status: 'waiting' },
    ],
  }
  const rows = agentRows(sampleAgent(), { assignments, pending: [] }, NOW, [])
  assert({
    given: 'an app, plain questions, a missing app, reviews and a problem',
    should: 'link only the explicitly targeted decision and preserve the normal approval paths',
    actual: rows.map((row) => (row.type === 'assignment' ? (row.requestApp ?? row.status) : row.type)),
    expected: [requestApp, 'page', 'page', 'review', 'waiting', 'waiting', requestApp],
  })
})
