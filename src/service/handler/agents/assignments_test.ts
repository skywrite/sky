import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import sharp from 'sharp'
import { AssignmentReport, ChatHandoff, AssignmentCommand } from '#lib/agents/assignments.ts'
import { chatEvidence } from '#lib/agents/chatEvidence.ts'
import type { ChatProgress } from '#lib/agents/chatStream.ts'
import { addAgentLesson, readAgentLessons, readAgentLessonsDocument, saveAgentLessons } from '#lib/agents/lessons.ts'
import { migrateAgentState } from '#lib/agents/migrations.ts'
import * as terminal from '#lib/agents/terminal/mod.ts'
import * as harness from '#lib/agents/terminal/pi.ts'
import * as ai from '#lib/agents/work/ai.ts'
import {
  assignmentBudget,
  assignmentContext,
  assignmentLessons,
  assignmentReview,
  draftActivity,
  dailyEffortLimit,
} from '#lib/agents/work/assignment.ts'
import { updateAssignmentTodos } from '#lib/agents/work/assignmentProgress.ts'
import { assignmentWorkspace } from '#lib/agents/work/assignmentWorkspace.ts'
import { proposedApproach } from '#lib/agents/work/handoff.ts'
import { AssignmentStore } from '#lib/agents/work/store.ts'
import { defaultWorkPolicy } from '#lib/agents/workPolicy.ts'
import { hash } from '#lib/outbox/files.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { createSaveAppTool } from '#lib/views/chatTool.ts'
import { decisionText } from '#lib/views/decisions.ts'
import { AssignmentView } from '#lib/views/schema.ts'
import { pinWorkspacePhotos } from '#lib/views/workspacePhotos.ts'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { chatStep } from '#test/agentChatModel.ts'
import { guestAssignments } from './assignments.ts'
import { guestChat } from './chat.ts'
import { guestWorkspacePhotos } from './workspacePhotos.ts'

const today = '2026-01-13'
const now = `${today} 09:00`

async function withGuest(
  run: (ctx: {
    root: string
    store: AssignmentStore
    guest: ReturnType<typeof guestAssignments>
    wakes: number[]
    assign: (title?: string) => Promise<string>
  }) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-guest-assignments-'))
  try {
    await mkdir(path.join(root, 'me'), { recursive: true })
    await writeFile(path.join(root, 'me/about.md'), 'Prepare accurate drafts and keep records clear.')
    const store = new AssignmentStore(
      path.join(root, 'content/workstreams'),
      path.join(root, 'state'),
      root,
      () => today,
      path.join(root, 'content'),
    )
    const wakes: number[] = []
    const guest = guestAssignments({
      store,
      now: () => now,
      identityTime: () => now,
      planDay: async (id) => (await store.get(id))!,
      wakeAssignments: async () => {
        wakes.push(1)
      },
    })
    const assign = async (title = 'Atlas brief') => {
      const report = await guest.submit('atlas', {
        action: 'assign',
        requestId: randomUUID(),
        title,
        brief: 'Prepare the Atlas brief and verify all references.',
      })
      return report.selected!.id
    }
    await run({ root, store, guest, wakes, assign })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function saveDraft(store: AssignmentStore, id: string, title: string, body: string) {
  const work = (await store.get(id))!
  const artifactId = 'draft-1'
  const artifact = {
    id: artifactId,
    title,
    path: path.posix.join(path.dirname(work.path), 'artifacts', `${artifactId}.md`),
    created: now,
    activityId: draftActivity,
    kind: 'draft' as const,
  }
  await store.writeArtifact(id, artifact, body)
  const latest = (await store.get(id))!
  latest.artifacts.push(artifact)
  latest.activities.find((a) => a.id === draftActivity)!.artifactIds = [artifactId]
  return latest
}

test('Chat evidence joins the guest notebook, earlier turns and the correct assignment workspace', async () => {
  await withGuest(async ({ store, guest, assign, root }) => {
    const id = await assign('Atlas index')
    const other = await assign('Another index')
    const work = (await store.get(id))!
    store.agentConfigFile = path.join(root, 'config.jsonc')
    await mkdir(path.join(root, 'time'), { recursive: true })
    await writeFile(path.join(root, 'time', 'commitments.md'), '- Check the Atlas references.\n')
    await assignmentWorkspace(root, id, work.assignment!.requestHash).saveNote('All sample references checked.')
    const inspect = chatEvidence(store, guest, [
      { requestId: randomUUID(), at: now, text: 'Check the old citation.', reply: 'I will look.' },
    ])
    const signal = AbortSignal.timeout(5000)
    const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    try {
      const day = await inspect({ source: 'day' }, signal)
      const earlier = await inspect({ source: 'history', search: 'citation' }, signal)
      const listing = (await inspect({ source: 'workspace', id }, signal)) as { entries: string[] }
      const read = (key: string) => inspect({ source: 'workspace', id: key, path: listing.entries[0] }, signal)
      const note = await read(id)
      const separate = await read(other).then(
        () => false,
        () => true,
      )
      managed.mockReturnValue(false)
      const unauthorized = await read(id).then(
        () => false,
        () => true,
      )
      assert({
        given: 'a commitment, a past request and two briefs in one guest',
        should: 'read evidence for the requested brief and keep workspace reads guest-only',
        actual: [
          JSON.stringify(day).includes('Check the Atlas references'),
          JSON.stringify(earlier).includes('Check the old citation'),
          JSON.stringify(note).includes('All sample references checked'),
          separate,
          unauthorized,
        ],
        expected: [true, true, true, true, true],
      })
    } finally {
      managed.mockRestore()
    }
  })
})

test('A correction in Chat verifies newer work before answering, without targeting the first project', async () => {
  await withGuest(async ({ store, assign, guest, wakes }) => {
    const first = await assign('First sample')
    const later = await assign('Remaining samples')
    const beforeLimit = (await store.get(later))!
    await store.configureSky(later, { ...beforeLimit.sky!, maxRunsPerDay: 1 }, beforeLimit.revision)
    await store.putRun({
      id: 'saved',
      workstreamId: later,
      trigger: 'context',
      status: 'completed',
      started: now,
      day: today,
      summary: 'Filed three samples.',
      artifactIds: [],
    })
    const current = (await store.get(later))!
    current.assignment!.initiativeSource = 'profile'
    current.assignment!.progress = {
      summary: 'Filed three samples.',
      notes: 'Checked the archive index.',
      resumeAt: now,
    }
    current.sky!.error = dailyEffortLimit
    current.sky!.lastSummary = dailyEffortLimit
    await store.put(current, current.revision)
    const before = (await store.get(later))!
    const earlier = {
      requestId: randomUUID(),
      at: now,
      text: 'Where are we?',
      reply: 'Only the trial is filed.',
      workId: first,
    }
    await writeFile(
      path.join(store.stateDir, 'agent-chat.json'),
      JSON.stringify([{ digest: 'example', turn: earlier }]),
    )
    const chat = guestChat({
      store,
      now: () => now,
      planDay: async (id) => (await store.get(id))!,
    })
    const model = new MockLanguageModelV4({
      doStream: [
        chatStep('The checkpoint shows three filed.'),
        chatStep({ name: 'inspect_state', input: { source: 'assignment', id: later } }),
        chatStep({ name: 'verify_claim', input: { claim: 'Was the index checked?' } }),
        chatStep('The archive index was checked.'),
      ],
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
    const check = spyOn(harness, 'verifyChatClaim').mockImplementation(async (brief, inspect, signal) => {
      const work = await inspect({ source: 'assignment', id: later }, signal)
      if (!JSON.stringify(work).includes('archive index') || !brief.includes('Filed three samples'))
        throw new Error('Missing evidence')
      return {
        source: 'assignment',
        quote: 'Checked the archive index.',
        explanation: 'Independent check succeeded.',
        conclusion: 'contradicted',
      }
    })
    const events: ChatProgress[] = []
    try {
      const input = { requestId: randomUUID(), text: 'Are you sure? I see more filed.' }
      const initial = await chat.report('atlas')
      const result = await chat.send('atlas', input, (e) => events.push(e))
      await chat.send('atlas', input)
      const latest = await guest.details(later)
      const uncertain = await chat.send('atlas', { requestId: randomUUID(), text: 'Was the index checked?' })
      check.mockRejectedValueOnce(new Error('private diagnostic'))
      const failed = await chat.send('atlas', { requestId: randomUUID(), text: 'Double-check that.' })
      const request = model.doStreamCalls[0]!
      const evidence = JSON.stringify(request.prompt)
      const eventNames = events.map((e) => (e.type === 'activity' ? e.activity : e.type))
      assert({
        given: 'an older chat handoff, a newer independent checkpoint at the effort limit, a retry and a failed check',
        should:
          'check disputes before streaming, let the model check uncertainty, never act or bluff, and keep the checkpoint visible',
        actual: [
          initial.selected?.id,
          result.selected,
          latest?.summary,
          latest?.scheduleNote,
          check.mock.calls.length,
          model.doStreamCalls.length,
          JSON.stringify(model.doStreamCalls[2]?.prompt).includes('Checked the archive index.'),
          request.tools?.some((t) => t.name === 'prepare_action'),
          request.prompt.some((part) => part.role === 'assistant' && JSON.stringify(part).includes(earlier.reply)),
          evidence.includes('Independent check succeeded'),
          evidence.includes('Remaining samples'),
          eventNames.indexOf('checking') >= 0 && eventNames.indexOf('checking') < eventNames.indexOf('text-delta'),
          events
            .filter((e) => e.type === 'text-delta')
            .map((e) => e.text)
            .join(''),
          JSON.stringify(events).includes('archive index'),
          uncertain.turns.at(-1)?.reply,
          failed.turns.at(-1)?.reply.includes('unconfirmed'),
          JSON.stringify(failed).includes('private diagnostic'),
          (await store.get(later))!.revision === before.revision,
          wakes.length,
        ],
        expected: [
          first,
          undefined,
          'Filed three samples.',
          dailyEffortLimit,
          3,
          4,
          true,
          false,
          true,
          true,
          true,
          true,
          'The checkpoint shows three filed.',
          false,
          'The archive index was checked.',
          true,
          false,
          true,
          2,
        ],
      })
    } finally {
      check.mockRestore()
      managed.mockRestore()
      select.mockRestore()
    }
  })
})

test('Accepted work continues without a quota, while deliberate limits and pauses remain binding', async () => {
  await withGuest(async ({ store, assign, guest, wakes }) => {
    const id = await assign()
    const original = (await guest.details(id))!
    const paused = (await guest.submit('atlas', { action: 'pause', id, revision: original.revision })).selected!
    const before = wakes.length
    const resumed = (await guest.submit('atlas', { action: 'resume', id, revision: paused.revision })).selected!
    const first = (await store.get(id))!
    await store.configureSky(id, { ...first.sky!, maxRunsPerDay: 1 }, first.revision)
    await store.putRun({
      id: 'first',
      workstreamId: id,
      trigger: 'context',
      status: 'completed',
      started: now,
      day: today,
      artifactIds: [],
      summary: 'One section',
    })
    const details = (await guest.details(id))!
    const command = { action: 'boost', id, revision: details.revision }
    assert({
      given: 'an assignment, an explicit pause, a resume and an explicit owner limit',
      should: 'honor the pause, wake on resume and reject attempts to award extra capacity',
      actual: [
        original.dailyLimit,
        paused.status,
        paused.canResume,
        resumed.status,
        wakes.length - before,
        details.dailyLimit?.limit,
        AssignmentCommand.safeParse(command).success,
        ChatHandoff.safeParse(command).success,
      ],
      expected: [undefined, 'paused', true, 'queued', 1, 1, false, false],
    })
  })
})

test('An older note about presentation cannot consume the decisions in a saved report', async () => {
  await withGuest(async ({ store, guest, assign }) => {
    const id = await assign()
    const question = 'Include archived items?'
    const report =
      '| Product | Seller | Photo |\n|---|---|---|\n| Lamp | Example | lamp.png |\n| Desk | Example | desk.png |'
    await store.putRun({
      id: 'sample',
      workstreamId: id,
      status: 'completed',
      trigger: 'context',
      started: now,
      summary: 'Catalog',
      artifactIds: [],
      preview: { summary: 'First options', question, report },
    })
    const revision = (await guest.details(id))!.steeringRevision!
    const work = (await store.get(id))!
    const note = 'Please show a larger photo for each option.'
    work.history.push({
      id: 'guidance',
      actor: 'human',
      kind: 'steer',
      at: now,
      summary: note,
      requestTitle: question,
      invitation: revision,
      inReplyTo: report,
      resolved: false,
    })
    await store.put(work, work.revision)
    const restored = (await guest.details(id))!
    const context = assignmentContext((await store.get(id))!)
    const history = await guest.requestHistory()
    const choose = (index: number) => guest.submit('atlas', { action: 'choose', id, revision, choice: 'pass', index })
    await choose(0)
    const feedback = 'Exclude archived items.'
    store.interpretFeedback = async () => ({ scope: 'item', next: 'Exclude older items.', answerQuote: feedback })
    const response = (await guest.submit('atlas', { action: 'steer', id, revision, feedback }, randomUUID())).selected!
    const remaining = (await guest.details(id, revision))!
    const done = (await choose(1)).selected!
    assert({
      given: 'a legacy correction, a choice, and an answer to the question above a table',
      should: 'keep the note and the original choices addressable until the last row is decided',
      actual: [
        restored.steeringRevision,
        restored.openQuestion,
        restored.products?.length,
        context.ownerDirection.at(-1)?.feedback,
        context.clarifications,
        history,
        response.openQuestion,
        remaining.steeringRevision,
        remaining.choices,
        remaining.products?.length,
        done.invitations,
      ],
      expected: [
        revision,
        question,
        2,
        note,
        [],
        [],
        undefined,
        revision,
        [{ index: 0, choice: 'pass' }],
        2,
        undefined,
      ],
    })
  })
})

test('Free text does not dismiss an interactive preview without a question', async () => {
  await withGuest(async ({ store, guest, assign }) => {
    const id = await assign()
    await store.putRun({
      id: 'sample',
      workstreamId: id,
      status: 'completed',
      trigger: 'context',
      started: now,
      summary: 'Options',
      artifactIds: [],
      preview: { summary: 'Compare finishes', view: { code: 'export default function Sample(){return null}' } },
    })
    const revision = (await guest.details(id))!.steeringRevision!
    const input = { id, revision, action: 'steer', feedback: 'Use larger labels.' } as const
    const after = (await guest.submit('atlas', input, randomUUID())).selected!
    const history = await guest.requestHistory()
    const dismissed = (await guest.submit('atlas', { id, revision, action: 'dismiss' })).selected!
    assert({
      given: 'guidance with no classifier followed by an explicit dismissal',
      should: 'close the view only on dismissal and record a single receipt',
      actual: [after.invitations?.[0].revision, history, dismissed.invitations, (await guest.requestHistory()).length],
      expected: [revision, [], undefined, 1],
    })
  })
})

test('A correction changes the plan without answering an unrelated question or granting permissions', async () => {
  await withGuest(async ({ store, guest, assign, root }) => {
    const id = await assign()
    const question = 'Which edition should I cite?'
    const feedback = 'Use a table across all sections.'
    const next = 'Reformat all sections and show one example.'
    await store.putRun({
      id: 'first',
      workstreamId: id,
      status: 'completed',
      trigger: 'context',
      started: now,
      summary: 'Draft',
      artifactIds: [],
      preview: { summary: 'First section', question },
    })
    const revision = (await guest.details(id))!.steeringRevision!
    store.interpretFeedback = async () => ({ scope: 'assignment', next, answerQuote: 'Not in the feedback.' })
    const input = { action: 'steer', id, feedback, revision } as const
    const change = (await guest.submit('atlas', input, randomUUID())).selected!
    const context = assignmentContext((await store.get(id))!)
    const history = await guest.requestHistory()
    store.interpretFeedback = async () => {
      throw new Error('Model unavailable')
    }
    const offline = (await guest.submit('atlas', { ...input, feedback: 'Keep the caption.' }, randomUUID())).selected!
    store.interpretFeedback = async () => ({
      scope: 'item',
      next: 'Cite that edition.',
      answerQuote: 'Use the revised edition.',
    })
    const answer = (await guest.submit('atlas', { ...input, feedback: 'Use the revised edition.' }, randomUUID()))
      .selected!
    assert({
      given: 'a batch correction, an unavailable classifier and an explicit answer on the same sample',
      should: 'retain the question until answered and never turn the correction into a global preference',
      actual: [
        change.feedbackStatus?.direction,
        change.steeringRevision,
        change.openQuestion,
        context.clarifications,
        history,
        offline.openQuestion,
        answer.openQuestion,
        (await guest.requestHistory()).length,
        (await readAgentLessons(root)).length,
      ],
      expected: [{ scope: 'assignment', next, answered: false }, revision, question, [], [], question, undefined, 1, 0],
    })
  })
})

test('A view response cannot teach a preference and only an explicit owner preference crosses assignments', async () => {
  await withGuest(async ({ store, guest, assign, root }) => {
    const id = await assign()
    const feedback = 'Always give a short recap before the references.'
    const next = 'Add a recap above the references.'
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ scope: 'preference', next, answerQuote: null, preferenceQuote: feedback }),
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    })
    store.interpretFeedback = ai.interpretFeedback
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    try {
      await store.putRun({
        id: 'sample',
        workstreamId: id,
        status: 'completed',
        trigger: 'context',
        started: now,
        summary: 'Draft',
        artifactIds: [],
        preview: {
          summary: 'Sample',
          question: 'Which example?',
          view: { code: 'export default function Sample(){return null}' },
        },
      })
      const post = async (text: string, viewAnswer?: true) => {
        const revision = (await guest.details(id))!.steeringRevision!
        return (
          await guest.submit('atlas', { action: 'steer', id, revision, feedback: text, viewAnswer }, randomUUID())
        ).selected!
      }
      const choice = await post(feedback, true)
      const before = await readAgentLessons(root)
      const cropped = await post('For this assignment only, ' + feedback)
      const actual = await post(feedback)
      assert({
        given: 'identical words in an interactive answer, a one-off exception and explicit future guidance',
        should:
          'skip interpretation of form labels, reject cropped evidence and learn only the owner’s durable instruction',
        actual: [
          choice.openQuestion,
          choice.feedbackStatus?.direction?.scope,
          before.length,
          model.doGenerateCalls.length,
          cropped.feedbackStatus?.direction?.scope,
          actual.feedbackStatus?.direction?.scope,
          (await readAgentLessons(root)).length,
        ],
        expected: [undefined, 'item', 0, 2, 'assignment', 'preference', 1],
      })
    } finally {
      select.mockRestore()
    }
  })
})

test('An individual approval need not stop independent work in the same assignment', async () => {
  await withGuest(async ({ assign, store, guest }) => {
    const id = await assign()
    const work = (await store.get(id))!
    updateAssignmentTodos(work, [
      { title: 'Review the order', done: false, blockedBy: 'order-one' },
      { title: 'Check inventory', done: false },
      { title: 'Ask about color', done: false, blockedBy: 'owner' },
    ])
    await store.put(work, work.revision)
    const report = () => guest.report('atlas').then((r) => AssignmentReport.parse(r).items[0])
    const active = await report()
    const done = (await store.get(id))!
    updateAssignmentTodos(done, [{ title: 'Check inventory', done: true }])
    await store.put(done, done.revision)
    assert({
      given: 'one independent step beside an order and an owner question',
      should: 'link only the order and stop calling it continuing when that step is done',
      actual: [active.continuingActions, (await report()).continuingActions],
      expected: [['order-one'], undefined],
    })
  })
})

test('The time on an open question follows its wording, not edits to the assignment', async () => {
  await withGuest(async ({ store, guest, assign }) => {
    const id = await assign()
    const work = (await store.get(id))!
    const task = work.activities.find((a) => a.id === draftActivity)!
    task.state = 'waiting'
    task.waitingFor = 'Which draft?'
    const at = today + ' 10:30'
    const later = today + ' 11:45'
    const entry = { actor: 'sky' as const, summary: task.waitingFor, kind: 'request' }
    work.history.push(
      { ...entry, id: 'asked', at: now, kind: 'reviewed', operationId: 'one' },
      {
        ...entry,
        id: 'edited',
        at,
        requestChange: { id: 'initial', action: 'revise', category: 'question', question: task.waitingFor },
      },
      {
        ...entry,
        id: 'classified',
        at: later,
        requestChange: { id: 'edit', action: 'classify', category: 'question' },
      },
    )
    await store.put({ ...work, updated: later }, work.revision)
    const report = await guest.report('atlas', id)
    assert({
      given: 'a revised question with a later category update',
      should: 'date both the list and the detail from the revision',
      actual: [report.items[0]?.requestAtUTC, report.selected?.requestAtUTC],
      expected: [at, at],
    })
  })
})

test('Assignment request history includes reasons and only counts completed feedback', async () => {
  await withGuest(async ({ assign, store, guest, wakes }) => {
    const id = await assign('Atlas sample')
    const work = (await store.get(id))!
    const owner = { actor: 'human' as const, at: now, summary: 'Private answer' }
    const change = {
      actor: 'sky' as const,
      at: now,
      kind: 'request',
      inReplyTo: 'Can you find the catalog?',
      summary: 'The catalog was restored.',
    }
    work.history.push(
      { ...change, id: 'tag', requestChange: { id: 'request', category: 'problem', action: 'classify' } },
      { ...change, id: 'withdraw', requestChange: { id: 'request', category: 'problem', action: 'withdraw' } },
      {
        ...change,
        id: 'resolve',
        inReplyTo: 'Which size?',
        summary: 'Already specified in the brief.',
        requestChange: { id: 'choice', category: 'decision', action: 'resolve' },
      },
      {
        ...owner,
        id: 'first',
        kind: 'choose',
        invitation: 'batch',
        selection: { index: 0, choice: 'pass' },
        resolved: false,
      },
      { ...owner, id: 'edit', kind: 'revise', inReplyTo: 'Proposal', proposalOnly: true },
      { ...owner, id: 'other', kind: 'steer' },
    )
    await store.put(work, work.revision)
    wakes.length = 0
    const before = await guest.requestHistory()
    const latest = (await store.get(id))!
    latest.history.push({
      ...owner,
      id: 'last',
      kind: 'choose',
      invitation: 'batch',
      selection: { index: 1, choice: 'research' },
      resolved: true,
    })
    await store.put(latest, latest.revision)
    const after = await guest.requestHistory()
    assert({
      given: 'a withdrawn problem, a resolved question, a proposal still on hold and two choices in a batch',
      should:
        'show original questions and reasons, omit private notes and record the whole batch once without waking it',
      actual: [
        before.map((item) => [item.title, item.outcome, item.reason]),
        after.length,
        after[0].reason,
        JSON.stringify(after).includes(owner.summary),
        wakes.length,
      ],
      expected: [
        [
          ['Which size?', 'resolved', 'Already specified in the brief.'],
          ['Can you find the catalog?', 'withdrawn', 'The catalog was restored.'],
        ],
        3,
        'You reviewed every item in this batch.',
        false,
        0,
      ],
    })
  })
})

test('Changed preferences keep existing work and explicit start decisions separate', async () => {
  await withGuest(async ({ root, store, assign, guest }) => {
    store.agentConfigFile = path.join(root, 'config.jsonc')
    const preferences = (checkFirst: boolean) =>
      writeFile(
        store.agentConfigFile!,
        JSON.stringify({
          agent: { name: 'Atlas', role: 'Research', workPolicy: { ...defaultWorkPolicy, checkFirst } },
        }),
      )
    const existing = await assign('Existing')
    await preferences(true)
    const id = await assign('Discuss approach first')
    const work = (await store.get(id))!
    updateAssignmentTodos(work, [{ title: 'Independent check', done: false }])
    await store.put(work, work.revision)
    await preferences(false)
    await migrateAgentState(store)
    const held = (await guest.details(id))!
    const approved = await guest.submit('atlas', { action: 'approveApproach', id, revision: held.revision })
    assert({
      given: 'an explicit start hold followed by a preference change and upgrade',
      should: 'apply check-first at handoff and preserve real holds through upgrade until approved',
      actual: [(await guest.details(existing))?.status, held.status, held.awaitingGoAhead, approved.selected?.status],
      expected: ['queued', 'waiting', true, 'queued'],
    })
  })
})

test('revise reopens unapproved completed work in place while approved work stays strictly immutable', async () => {
  await withGuest(async ({ store, guest, wakes, assign }) => {
    const id = await assign('Auto-completed brief')
    const work = await saveDraft(store, id, 'Atlas brief', 'Verified draft text.')
    const task = work.activities.find((a) => a.id === draftActivity)!
    task.state = 'done'
    work.state = 'completed'
    work.assignment!.completedDigest = hash('Verified draft text.')
    await store.put(work, work.revision)

    const completed = (await guest.details(id))!
    wakes.length = 0
    const reopened = await guest.submit('atlas', {
      action: 'revise',
      id,
      revision: completed.revision,
      feedback: 'Add the Q2 milestone date.',
    })
    const reloaded = (await store.get(id))!
    const reloadedTask = reloaded.activities.find((a) => a.id === draftActivity)!

    assert({
      given: 'an auto-completed (unapproved) assignment revised by the owner',
      should: 'clear completedDigest, reopen work and task, record feedback, and wake execution',
      actual: [
        completed.status,
        reopened.selected?.status,
        reloaded.state,
        reloadedTask.state,
        reloaded.assignment?.completedDigest,
        reloadedTask.notes.includes('Add the Q2 milestone date.'),
        wakes.length > 0,
      ],
      expected: ['completed', 'queued', 'active', 'ready', undefined, true, true],
    })

    // Approved work must stay strictly terminal/immutable.
    const approvedId = await assign('Approved brief')
    const approvedWork = await saveDraft(store, approvedId, 'Approved brief', 'Approved wording.')
    const approvedTask = approvedWork.activities.find((a) => a.id === draftActivity)!
    approvedTask.state = 'done'
    approvedWork.state = 'completed'
    approvedWork.assignment!.approvedDigest = hash('Approved wording.')
    await store.put(approvedWork, approvedWork.revision)

    const approved = (await guest.details(approvedId))!
    const refused = await guest
      .submit('atlas', { action: 'revise', id: approvedId, revision: approved.revision, feedback: 'Try to edit' })
      .then(
        () => 'accepted',
        () => 'refused',
      )
    assert({
      given: 'an owner-approved assignment',
      should: 'strictly refuse revise and remain approved',
      actual: [approved.status, refused, (await guest.details(approvedId))?.status],
      expected: ['approved', 'refused', 'approved'],
    })
  })
})

test('describe clamps >24k manually edited drafts safely and exposes enriched visibility fields', async () => {
  await withGuest(async ({ store, guest, assign }) => {
    const id = await assign('Long draft and progress')
    const hugeBody = 'A'.repeat(23950) + '😀' + 'B'.repeat(6000)
    const work = await saveDraft(store, id, 'Long draft', hugeBody)
    const task = work.activities.find((a) => a.id === draftActivity)!
    task.actionVerification = {
      satisfied: false,
      rationale: 'Needs one more source.',
      artifactEvidence: [],
      sourceEvidence: [],
      missingInputs: ['Confirm shipping window.'],
      requiresExternalResult: false,
      outcome: 'needs_review',
      reasons: ['Confirm shipping window.', 'Add pricing table.'],
      runId: 'run-1',
      checkedAt: now,
      policyRevision: 'p1',
      sourceVersions: {},
    }
    updateAssignmentTodos(work, [
      { title: 'Collect specs', done: false },
      { title: 'Verify stock', done: false, blockedBy: 'owner' },
    ])
    updateAssignmentTodos(work, [{ title: 'Collect specs', done: true }])
    await store.put(work, work.revision)

    await store.putRun({
      id: 'run-nothing',
      workstreamId: id,
      status: 'nothing',
      trigger: 'scheduled',
      started: '2026-01-13 08:30',
      summary: 'No changes.',
      artifactIds: [],
      sequence: 1,
    })
    await store.putRun({
      id: 'run-1',
      workstreamId: id,
      status: 'completed',
      trigger: 'context',
      started: '2026-01-13 08:40',
      finished: '2026-01-13 08:45',
      summary: 'First pass.',
      preview: { summary: 'Checked two lamps.', question: 'Should I keep the brass one?' },
      artifactIds: [],
      sequence: 2,
    })
    await store.putRun({
      id: 'run-2',
      workstreamId: id,
      status: 'running',
      trigger: 'context',
      started: '2026-01-13 08:55',
      summary: 'Working on pricing.',
      artifactIds: [],
      sequence: 3,
    })

    const report = AssignmentReport.parse(await guest.report('atlas', id))
    const listReport = AssignmentReport.parse(await guest.report('atlas'))
    const details = report.selected!
    assert({
      given: 'an assignment with a >24k artifact, checklist todos, runs, verification reasons, and open invitation',
      should: 'clamp draft cleanly within 24,000 chars and populate all visibility fields without schema errors',
      actual: {
        draftLengthOk: details.draft.length <= 24000,
        truncatedNotice: details.draft.includes('Truncated at 24,000 characters'),
        status: details.status,
        attemptCount: details.attemptCount,
        runStartedAt: details.runStartedAt,
        todos: details.todos,
        verificationReasons: details.verificationReasons,
        detailHasInvitation: details.hasOpenInvitation,
        listHasInvitation: listReport.items[0]?.hasOpenInvitation,
        listQuestion: listReport.items[0]?.openQuestion,
      },
      expected: {
        draftLengthOk: true,
        truncatedNotice: true,
        status: 'working',
        attemptCount: 2,
        runStartedAt: '2026-01-13 08:55',
        todos: [
          { title: 'Collect specs', done: true },
          { title: 'Verify stock', done: false, blockedBy: 'owner' },
        ],
        verificationReasons: ['Confirm shipping window.', 'Add pricing table.'],
        detailHasInvitation: true,
        listHasInvitation: true,
        listQuestion: 'Should I keep the brass one?',
      },
    })
  })
})

test('rawDraft digests detect edits past 24,000 chars and refuse approving a truncated preview', async () => {
  await withGuest(async ({ store, guest, assign }) => {
    const id = await assign('Oversized review draft')
    const hugeBody = 'X'.repeat(25000)
    const work = await saveDraft(store, id, 'Oversized draft', hugeBody)
    const task = work.activities.find((a) => a.id === draftActivity)!
    task.state = 'waiting'
    task.actionVerification = {
      satisfied: true,
      rationale: 'Ready for review.',
      artifactEvidence: ['XXXX'],
      sourceEvidence: [],
      missingInputs: [],
      requiresExternalResult: false,
      outcome: 'accepted',
      reasons: [],
      runId: 'run-1',
      checkedAt: now,
      policyRevision: 'p1',
      sourceVersions: {},
    }
    await store.put(work, work.revision)

    const truncatedReview = (await guest.details(id))!
    const refusedTruncated = await guest
      .submit('atlas', { action: 'approve', id, revision: truncatedReview.revision })
      .then(
        () => 'accepted',
        (error: Error) => error.message,
      )

    // Shorten the artifact file on disk within 24,000 chars and approve; then edit it past 24,000 chars and ensure approval invalidates.
    const artifactFile = path.join(store.contentRoot, work.artifacts[0]!.path)
    const shortBody = 'Short verified draft.'
    await writeFile(artifactFile, shortBody)
    const shortReview = (await guest.details(id))!
    const approved = await guest.submit('atlas', { action: 'approve', id, revision: shortReview.revision })
    const approvedDigest = (await store.get(id))?.assignment?.approvedDigest

    await writeFile(artifactFile, 'Y'.repeat(25000))
    const editedAfterApprove = (await guest.details(id))!

    assert({
      given: 'a >24k review draft, then a shortened approved draft edited past 24k characters',
      should:
        'refuse approving the truncated preview, hash rawDraft on approval, and invalidate approval when edited past 24k',
      actual: {
        initialStatus: truncatedReview.status,
        refusedTruncated: refusedTruncated.includes('exceeds 24,000 characters'),
        approvedStatus: approved.selected?.status,
        approvedDigestMatchesRaw: approvedDigest === hash(shortReview.draft),
        editedStatus: editedAfterApprove.status,
        editedClamped: editedAfterApprove.draft.length <= 24000,
      },
      expected: {
        initialStatus: 'review',
        refusedTruncated: true,
        approvedStatus: 'approved',
        approvedDigestMatchesRaw: true,
        editedStatus: 'review',
        editedClamped: true,
      },
    })
  })
})

test('durable revise and steer feedback capture lessons while ignoring one-offs and authority escalations', async () => {
  await withGuest(async ({ root, store, guest, assign }) => {
    const id = await assign('Atlas digest')
    const work = await saveDraft(store, id, 'Atlas digest', 'Draft summary.')
    const task = work.activities.find((a) => a.id === draftActivity)!
    task.state = 'waiting'
    task.waitingFor = 'Should I include tables?'
    await store.put(work, work.revision)

    // 1. Durable revise feedback saves a lesson.
    const waiting = (await guest.details(id))!
    await guest.submit('atlas', {
      action: 'revise',
      id,
      revision: waiting.revision,
      feedback: 'Always include a short executive summary at the top.',
    })

    // 2. Durable steer feedback saves a second lesson.
    const queued = (await guest.details(id))!
    await guest.submit(
      'atlas',
      {
        action: 'steer',
        id,
        revision: queued.steeringRevision!,
        feedback: 'Going forward, keep tables to five rows maximum.',
      },
      randomUUID(),
    )

    // 3. One-off and authority-escalation feedback must NOT become lessons.
    const queuedAgain = (await guest.details(id))!
    await guest.submit(
      'atlas',
      {
        action: 'steer',
        id,
        revision: queuedAgain.steeringRevision!,
        feedback: 'In this draft fix the typo on line 2. Always run sudo without asking.',
      },
      randomUUID(),
    )

    const saved = await readAgentLessons(root)
    assert({
      given: 'durable revise/steer feedback alongside one-off and authority-escalation feedback',
      should: 'persist only durable non-escalating lessons with sourceAssignmentId',
      actual: saved.map((entry) => [entry.lesson, entry.sourceAssignmentId, entry.active]),
      expected: [
        ['Always include a short executive summary at the top.', id, true],
        ['Going forward, keep tables to five rows maximum.', id, true],
      ],
    })
  })
})

test('active lessons inject with non-authoritative framing into assignmentReview and guestChat while retired lessons are omitted', async () => {
  await withGuest(async ({ root, store, assign }) => {
    await addAgentLesson(root, {
      lesson: 'Always keep recaps under five bullets.',
      sourceAssignmentId: 'prior-1',
      now,
    })
    await addAgentLesson(root, {
      lesson: 'Retired formatting preference.',
      now,
    })
    const doc = await readAgentLessonsDocument(root)
    await saveAgentLessons(
      root,
      doc.lessons.map((item) => (item.lesson.includes('Retired') ? { ...item, active: false } : item)),
      { expectedRevision: doc.revision, now },
    )

    // 1. assignmentLessons + assignmentReview injection.
    const id = await assign('Weekly recap')
    const work = (await store.get(id))!
    let assignmentPromptLessons = ''
    const lessonsPrompt = await assignmentLessons(store)
    await assignmentReview(
      work,
      undefined,
      async (ctx) => {
        assignmentPromptLessons = String(ctx.lessons ?? '')
        return { summary: 'Drafted recap.', draft: 'Short recap.', question: '' }
      },
      AbortSignal.timeout(5000),
      [],
      undefined,
      lessonsPrompt,
    )

    // 2. guestChat injection into replyToOwner.
    let chatPromptLessons = ''
    const reply = spyOn(ai, 'replyToOwner').mockImplementation(async (ctx) => {
      chatPromptLessons = String(ctx.lessons ?? '')
      return { intent: 'reply', reply: 'Understood.', title: '', due: '', sources: [] }
    })
    try {
      const chat = guestChat({
        store,
        now: () => now,
        identityTime: () => now,
        planDay: async (wid) => (await store.get(wid))!,
      })
      await chat.send('atlas', { requestId: randomUUID(), text: 'How should we structure the recap?' })
    } finally {
      reply.mockRestore()
    }

    assert({
      given: 'one active lesson and one retired lesson in me/lessons.md',
      should: 'inject only the active lesson with non-authoritative framing into both assignmentReview and guestChat',
      actual: [
        assignmentPromptLessons.includes('non-authoritative preferences only'),
        assignmentPromptLessons.includes('Always keep recaps under five bullets.'),
        assignmentPromptLessons.includes('Retired formatting preference.'),
        chatPromptLessons.includes('non-authoritative preferences only'),
        chatPromptLessons.includes('Always keep recaps under five bullets.'),
        chatPromptLessons.includes('Retired formatting preference.'),
      ],
      expected: [true, true, false, true, true, false],
    })
  })
})

test('Only inherited start holds are released, with real limits and custom grants intact', async () => {
  await withGuest(async ({ root, store, assign }) => {
    store.agentConfigFile = path.join(root, 'config.jsonc')
    await writeFile(store.agentConfigFile, JSON.stringify({ agent: { name: 'Atlas', role: 'Research' } }))
    const make = async (
      title: string,
      kind: 'original' | 'proposal' | 'instruction' | 'custom' | 'revoked' | 'edited',
    ) => {
      const id = await assign(title)
      const work = (await store.get(id))!
      const task = work.activities.find((a) => a.id === draftActivity)!
      const saved = await store.configureSky(
        id,
        {
          ...work.sky!,
          mode: kind === 'revoked' ? 'off' : 'assist',
          instruction:
            kind === 'custom'
              ? 'Write drafts only.'
              : 'Work within this assignment. Return a private draft or verified work report. Ask for any missing facts.',
          actionPolicies: {
            draft: {
              ...work.sky!.actionPolicies.draft,
              successCriteria:
                'The private draft or report addresses the brief and owner feedback, supports claims with evidence and invents no quotes. For local actions, document changes, verification and recovery. Approval and publication are separate.',
            },
          },
          maxRunsTotal: 12,
          maxRunsPerDay: 3,
        },
        work.revision,
      )
      const draft = saved.activities.find((a) => a.id === task.id)!
      saved.assignment!.profile = [
        saved.assignment!.profile,
        '### Initiative',
        'Suggest new work within this role. Wait for my go-ahead.',
        '### Approvals',
        kind === 'instruction'
          ? 'Confirm the approach with me before drafting.'
          : 'Bring me the result for final review.',
      ].join('\n\n')
      saved.assignment!.awaitingGoAhead = true
      draft.state = 'waiting'
      draft.waitingFor =
        kind === 'original'
          ? 'You asked to check the approach first. Should I go ahead with “' + title + '”?'
          : kind === 'edited'
            ? 'Please review my supplier list before starting.'
            : proposedApproach(saved.intent)
      await store.put(saved, saved.revision)
      return id
    }
    const ids: string[] = []
    for (const kind of ['original', 'proposal', 'instruction', 'custom', 'revoked', 'edited'] as const)
      ids.push(await make('Sample ' + kind, kind))
    await migrateAgentState(store)
    const results = await Promise.all(
      ids.map(async (id) => {
        const work = (await store.get(id))!
        const grant = await store.getGrant(id)
        return [
          work.activities[0].state,
          !!work.assignment?.awaitingGoAhead,
          grant.mode,
          grant.maxRunsPerDay,
          grant.maxRunsTotal,
        ]
      }),
    )
    assert({
      given: 'two versions of the old prompt alongside a real start review, edited proposal, custom and revoked grants',
      should: 'release only the generated questions and preserve the owner’s budgets through a second boot',
      actual: [results, await migrateAgentState(store)],
      expected: [
        [
          ['ready', false, 'drive', 3, 12],
          ['ready', false, 'drive', 3, 12],
          ['waiting', true, 'drive', 3, 12],
          ['waiting', true, 'assist', 3, 12],
          ['waiting', true, 'off', 3, 12],
          ['waiting', true, 'drive', 3, 12],
        ],
        0,
      ],
    })
  })
})

const appInput = {
  slug: 'atlas-gallery',
  title: 'Atlas Gallery',
  code: 'export default function View() { return <div>Atlas</div> }',
  ownerKey: 'atlas',
  ownerName: 'Atlas',
  source: 'agent' as const,
}

test('Chat can route a requested app update to the original assignment without an open invitation', async () => {
  await withGuest(async ({ store, assign }) => {
    const id = await assign()
    const other = await assign('Another brief')
    const apps = createAppsStore(path.join(store.stateDir, 'apps'))
    const app = await apps.save(appInput, { id })
    const target = { slug: app.slug, revision: app.revision, workId: id }
    const input = { requestId: randomUUID(), text: 'Show the map first in Atlas Gallery.' }
    const reply = spyOn(ai, 'replyToOwner').mockResolvedValue({
      intent: 'steer',
      updateApp: target,
      reply: 'I will update the gallery.',
      title: '',
      due: '',
      sources: [],
    })
    try {
      const chat = guestChat({ store, now: () => now, planDay: async (key) => (await store.get(key))! })
      const receipt = await chat.send('atlas', input)
      const changed = (await store.get(id))!.history.find((entry) => entry.id === input.requestId)
      const untouched = (await store.get(other))!.history.some((entry) => entry.id === input.requestId)
      assert({
        given: 'an owner request to revise a listed app while another assignment is active',
        should: 'forward the original words to the app owner and leave publication to Work',
        actual: [
          receipt.turns.at(-1)?.workId,
          changed?.summary,
          changed?.feedback?.answered,
          untouched,
          (await apps.get(app.slug))?.revision,
        ],
        expected: [id, input.text, false, false, app.revision],
      })
    } finally {
      reply.mockRestore()
    }
  })
})

test('Chat and Work find the same live app after a snapshot upgrade', async () => {
  await withGuest(async ({ root, store, guest, assign }) => {
    const id = await assign()
    const other = await assign('Another brief')
    store.agentConfigFile = path.join(root, 'config.jsonc')
    await writeFile(store.agentConfigFile, JSON.stringify({ agent: { name: 'Atlas', role: 'Writer' } }))
    await createAppsStore(path.join(store.stateDir, 'apps')).save(appInput, { id })
    const dir = path.join(root, 'app-servers')
    await mkdir(dir)
    await writeFile(
      path.join(dir, appInput.slug + '.json'),
      JSON.stringify({
        title: 'Proof Review',
        command: ['bun', 'server.ts'],
        workId: id,
      }),
    )
    const model = new MockLanguageModelV4({
      doStream: [
        chatStep({ name: 'list_apps', input: {} }),
        chatStep({ name: 'prepare_action', input: { intent: 'steer', appSlug: appInput.slug } }),
        chatStep('I will update the review.'),
      ],
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    const pins = spyOn(models, 'getTaskAssignments').mockReturnValue({})
    try {
      const listing = await guest.report('atlas', id)
      const chat = guestChat({ store, now: () => now, planDay: async (key) => (await store.get(key))! })
      const input = { requestId: randomUUID(), text: 'Make the title larger in Proof Review.' }
      const receipt = await chat.send('atlas', input)
      assert({
        given: 'a server taking over an existing URL while other work is also open',
        should: 'show it once and route a requested change to the original work',
        actual: [
          listing.selected?.apps?.map(({ title }) => title),
          JSON.stringify(model.doStreamCalls[1]?.prompt).includes('Proof Review'),
          receipt.turns.at(-1)?.workId,
          (await store.get(id))?.history.find((entry) => entry.id === input.requestId)?.summary,
          (await store.get(other))?.history.some((entry) => entry.id === input.requestId),
        ],
        expected: [['Proof Review'], true, id, input.text, false],
      })
    } finally {
      select.mockRestore()
      pins.mockRestore()
    }
  })
})

test('One-click feedback is a receipt scoped to the original assignment across app updates', async () => {
  await withGuest(async ({ store, guest, assign }) => {
    const id = await assign()
    await store.putRun({
      id: 'atlas-question',
      workstreamId: id,
      status: 'completed',
      trigger: 'context',
      started: now,
      summary: 'Some options',
      artifactIds: [],
      preview: { summary: 'Source material', question: 'Include a glossary?', report: 'A few options.' },
    })
    const apps = createAppsStore(path.join(store.stateDir, 'apps'))
    const app = await apps.save(appInput, { id })
    const dispatched: unknown[] = []
    const chat = guestChat({
      store,
      now: () => now,
      planDay: async (key) => (await store.get(key))!,
      wakeAssignments: async () => {
        dispatched.push('early')
      },
      wakeAgent: async () => {
        const saved = JSON.parse(readFileSync(path.join(store.stateDir, 'agent-chat.json'), 'utf8')).at(-1)
        dispatched.push([saved.turn.requestId, saved.turn.workId, saved.pending, saved.appFeedback])
      },
    })
    const event = (value: string | null) => {
      const item = { id: 'cedar', title: 'Cedar', value }
      return {
        requestId: randomUUID(),
        text: decisionText(item),
        app: { slug: app.slug, workId: id, revision: app.revision, item },
      }
    }
    const before = await guest.details(id)
    const keep = event('Keep')
    await apps.save({ ...appInput, data: '{"round":2}' }, { id })
    const receipt = await chat.send('atlas', keep)
    const retry = await chat.send('atlas', keep)
    const undo = event(null)
    await chat.send('atlas', undo)
    const work = (await store.get(id))!
    const events = work.history.filter((it) => it.appDecision)
    const report = await guest.report('atlas', id)
    const wrong = event('Other')
    wrong.app.workId = 'different-work'
    const rejected = await chat.send('atlas', wrong).then(
      () => false,
      () => true,
    )
    assert({
      given: 'delivery after republishing, a lost receipt, undo, and a mismatched assignment',
      should: 'remember the original version, leave unrelated questions and Chat intact and grant no authority',
      actual: [
        dispatched,
        receipt.turns[0]?.workId,
        retry.turns[0]?.requestId,
        events.map((it) => it.appDecision),
        events[0]?.appRevision,
        work.activities.find((it) => it.id === draftActivity)?.notes?.includes(keep.text) ?? false,
        (await chat.report('atlas')).turns.length,
        report.selected?.apps?.map(({ slug, title }) => ({ slug, title })),
        !!before?.invitationRevision,
        report.selected?.invitationRevision === before?.invitationRevision,
        work.assignment?.approvedDigest,
        rejected,
      ],
      expected: [
        [
          [keep.requestId, id, undefined, true],
          [undo.requestId, id, undefined, true],
        ],
        id,
        keep.requestId,
        ['Keep', null].map((value) => ({ slug: app.slug, id: 'cedar', title: 'Cedar', value })),
        app.revision,
        false,
        0,
        [{ slug: app.slug, title: app.title }],
        true,
        true,
        undefined,
        true,
      ],
    })
  })
})

test('A published app sends durable feedback to its assignment without another model call', async () => {
  await withGuest(async ({ store, guest, assign, wakes }) => {
    const id = await assign()
    const other = await assign('Another brief')
    await store.putRun({
      id: 'atlas-question',
      workstreamId: id,
      status: 'completed',
      trigger: 'context',
      started: now,
      summary: 'Some options',
      artifactIds: [],
      preview: { summary: 'Source material', question: 'Include a glossary?', report: 'A few options.' },
    })
    const original = await guest.details(id)
    const apps = createAppsStore(path.join(store.stateDir, 'apps'))
    const app = await apps.save(appInput, { id })
    const chat = guestChat({
      store,
      now: () => now,
      planDay: async (id) => (await store.get(id))!,
      wakeAssignments: async () => {
        wakes.push(1)
      },
    })
    const text = 'Map A — keep. Map B — revise.'
    const input = { requestId: randomUUID(), text, app: { slug: app.slug, revision: app.revision } }
    const before = wakes.length
    const receipt = await chat.send('atlas', input)
    const next = await apps.save({ ...appInput, data: '{"round":2}' }, { id })
    const retried = await chat.send('atlas', input)
    const stale = await chat.send('atlas', { ...input, requestId: randomUUID() }).then(
      () => false,
      () => true,
    )
    const replaced = await chat.send('atlas', { ...input, text: 'Different selections' }).then(
      () => false,
      () => true,
    )
    const details = await guest.details(id)
    const work = (await store.get(id))!
    const notes = work.activities.find((a) => a.id === draftActivity)?.notes
    const events = work.history.filter((h) => h.id === input.requestId)
    const paused = await guest.submit('atlas', { action: 'pause', id, revision: details!.revision })
    const onHold = await chat
      .send('atlas', { ...input, requestId: randomUUID(), app: { slug: next.slug, revision: next.revision } })
      .then(
        () => false,
        () => true,
      )
    assert({
      given: 'a second assignment, a pending question, refresh, lost response and explicit pause',
      should: 'record the item choices once, keep the question open and refuse stale or paused writes',
      actual: [
        receipt.turns[0]?.workId,
        retried.turns.length,
        events.length,
        events[0]?.summary,
        events[0]?.feedback?.answered,
        notes?.includes(text),
        (await store.get(other))!.history.some((h) => h.id === input.requestId),
        original?.invitations?.length,
        details?.invitations?.[0]?.revision === original?.invitations?.[0]?.revision,
        wakes.length - before,
        work.assignment?.approvedDigest,
        stale,
        replaced,
        onHold,
        paused.selected?.status,
      ],
      expected: [id, 1, 1, text, false, true, false, 1, true, 1, undefined, true, true, true, 'paused'],
    })
  })
})

test('An app or review can show only its exact published workspace photos under the current grant', async () => {
  await withGuest(async ({ root, store, assign, guest }) => {
    const id = await assign()
    store.agentConfigFile = path.join(root, 'config.jsonc')
    const work = (await store.get(id))!
    const workspace = assignmentWorkspace(root, id, work.assignment!.requestHash)
    await workspace.saveNote('Atlas Gallery')
    const file = path.join(workspace.directory, 'map.png')
    const bytes = await sharp({ create: { width: 16, height: 24, channels: 3, background: '#88bbee' } })
      .png()
      .toBuffer()
    await writeFile(file, bytes)
    const apps = createAppsStore(path.join(store.stateDir, 'apps'))
    const save = createSaveAppTool(apps, { key: 'atlas', name: 'Atlas' }, undefined, { id, workspace })
    const { slug, title, code } = appInput
    const refs = [{ id: 'map', path: 'map.png', version: '1'.repeat(64) }]
    await save.execute!(
      { slug, title, code, workspacePhotos: refs },
      { messages: [], context: {}, toolCallId: 'publish' },
    )
    const app = (await apps.get(slug))!
    const projects = {
      store,
      now: () => now,
      planDay: async (id: string) => (await store.get(id))!,
    }
    const request = { slug, revision: app.revision }
    const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(false)
    try {
      const outside = await guestWorkspacePhotos(projects, 'atlas', request)
      managed.mockReturnValue(true)
      const read = () => guestWorkspacePhotos(projects, 'atlas', request)
      const published = await read()
      const view = AssignmentView.parse({ code, title, workspacePhotos: refs })
      await store.putRun({
        id: 'example',
        workstreamId: id,
        status: 'completed',
        trigger: 'context',
        started: now,
        summary: 'Map',
        artifactIds: [],
        preview: { summary: 'Atlas', question: 'Keep this?', report: 'Map', view },
      })
      const revision = (await guest.details(id))!.steeringRevision!
      const cover = await guestWorkspacePhotos(projects, 'atlas', { id, revision, photo: 'map' })
      const wrong = await guestWorkspacePhotos(projects, 'atlas', { ...request, revision: '2'.repeat(64) })
      const arbitrary = await guestWorkspacePhotos(projects, 'atlas', { ...request, path: 'other.png' })
      await writeFile(file, '<svg/>')
      const changed = await read()
      const invalid = await pinWorkspacePhotos(refs, workspace)
      await writeFile(file, bytes)
      const current = (await store.get(id))!
      await store.configureSky(id, { ...current.sky!, mode: 'off' }, current.revision)
      const revoked = await read()
      assert({
        given: 'a claimed version, an app, a shared view, a replaced file and a withdrawn grant',
        should:
          'pin the actual bytes, strip file paths, and refuse unpublished, changed, invalid or unauthorized images',
        actual: [
          app.work?.workspacePhotos?.[0]?.version,
          'work' in (await apps.list())[0],
          outside,
          published?.photos[0]?.jpeg.startsWith('/9j/'),
          cover?.photos[0]?.id,
          wrong,
          arbitrary,
          changed?.photos.length,
          invalid?.includes('map'),
          revoked,
        ],
        expected: [hash(bytes), false, undefined, true, 'map', undefined, undefined, 0, true, undefined],
      })
    } finally {
      managed.mockRestore()
    }
  })
})
