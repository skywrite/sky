import { spyOn } from 'bun:test'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hash } from '#lib/outbox/files.ts'
import { dailyEffortLimit, openPreviews } from '#lib/workstreams/assignment.ts'
import { acceptAssignment } from '#lib/workstreams/handoff.ts'
import { runAssignment } from '#lib/workstreams/runner.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import type { AssignmentPreview, WorkstreamRecord } from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { now, profile, withAssignment } from '../../test/assignmentTrial.ts'
import { migrateAgentState } from './migrations.ts'
import { recoverAssignments } from './recovery.ts'
import type { RequestReview } from './requestPlan.ts'
import * as activity from './software/activity.ts'
import * as terminal from './terminal/mod.ts'

const active = async () => true
const heartbeat = (store: WorkstreamStore) => recoverAssignments(store, now, active, async () => null)
const open = async (store: WorkstreamStore, id: string) => openPreviews((await store.get(id))!, await store.runs(id))

async function sample(store: WorkstreamStore, id: string, question: string, category?: AssignmentPreview['category']) {
  const work = (await store.get(id))!
  const sequence = work.history.length
  const operationId = 'run-' + sequence
  const summary = 'Sample ' + sequence
  await store.putRun({
    id: operationId,
    workstreamId: id,
    status: 'completed',
    trigger: 'scheduled',
    started: now,
    summary,
    artifactIds: [],
    sequence,
    samples: [{ preview: { summary, question, category, report: 'Saved findings.' } }],
  })
  work.history.push({ actor: 'sky', kind: 'progress', at: now, id: 'entry-' + sequence, summary, operationId })
  await store.put(work, work.revision)
}

function reviewer(
  store: WorkstreamStore,
  assess: (request: { id: string; question: string }) => Omit<RequestReview, 'id'>,
  build = () => 'build-one',
) {
  let calls = 0
  store.requestReviewer = {
    active,
    build: async () => build(),
    review: async ({ requests }) => {
      calls++
      return {
        reviews: (requests as { id: string; question: string }[]).map((ask) => ({ id: ask.id, ...assess(ask) })),
      }
    },
  }
  return () => calls
}

const keep = { action: 'keep', category: 'decision', reason: 'The owner still needs to choose.' } as const

test('An upgrade reviews historical questions once and keeps the existing invitation address', async () => {
  await withAssignment('Compare options.', async (store, id) => {
    const file = join(store.stateDir, 'agent-migrations.json')
    await writeFile(file, '{"version":3}')
    await sample(store, id, 'Which finish?')
    const original = (await open(store, id))[0]
    let version = 'one'
    const calls = reviewer(
      store,
      () => keep,
      () => version,
    )
    await migrateAgentState(store)
    await heartbeat(store)
    await heartbeat(store)
    const first = calls()
    version = 'two'
    await heartbeat(store)
    const [current] = await open(store, id)
    const work = (await store.get(id))!
    assert({
      given: 'an unanswered legacy preference, repeated checks and a later installed build',
      should: 'migrate once, classify without losing the invitation, then recheck only when evidence changes',
      actual: [
        JSON.parse(await readFile(file, 'utf8')).version,
        first,
        calls(),
        current.preview.category,
        current.revision === original.revision,
        work.history.filter((h) => h.requestChange).length,
      ],
      expected: [5, 1, 2, 'decision', true, 1],
    })
  })
})

test('Agent consolidates equivalent asks and revises or retires only those supported by later evidence', async () => {
  await withAssignment('Prepare an inventory.', async (store, id) => {
    for (const question of [
      'Earlier choice',
      'Newer choice',
      'Missing count',
      'Optional appendix',
      'Size and color',
      'Unrelated',
    ])
      await sample(store, id, question)
    const before = await open(store, id)
    const survivor = before.find((a) => a.preview.question === 'Newer choice')!
    const previous = before.find((a) => a.preview.question === 'Size and color')!
    const work = (await store.get(id))!
    const quote = 'There are four. Skip the appendix. The size is medium.'
    work.history.push({
      id: 'reply',
      at: now,
      actor: 'human',
      kind: 'steer',
      summary: quote,
      invitation: 'another',
      feedback: { scope: 'item', answered: true, next: 'Use the answer.' },
    })
    await store.put(work, work.revision)
    const calls = reviewer(store, ({ question }) => {
      const supported = {
        category: 'question',
        reason: 'The owner clarified the inventory.',
        source: 'reply',
        quote,
      } as const
      switch (question) {
        case 'Earlier choice':
          return { ...keep, action: 'consolidate', into: survivor.revision }
        case 'Missing count':
          return { ...supported, action: 'resolve' }
        case 'Optional appendix':
          return { ...supported, action: 'withdraw' }
        case 'Size and color':
          return { ...supported, action: 'revise', question: 'Which color?' }
        case 'Unrelated':
          return { ...supported, action: 'resolve', quote: 'Invented evidence' }
        default:
          return keep
      }
    })
    await heartbeat(store)
    await heartbeat(store)
    const pending = await open(store, id)
    const revised = pending.find((a) => a.preview.question === 'Which color?')
    const saved = (await store.get(id))!
    assert({
      given: 'related questions in one assignment, a later owner response and one false citation',
      should: 'keep a real survivor, preserve reports and history, and reject the unsupported closure',
      actual: [
        calls(),
        pending.map((a) => a.preview.question).sort(),
        revised?.revision !== previous.revision,
        revised?.preview.report,
        saved.history.filter((h) => h.actor === 'human').length,
        saved.history.find((h) => h.requestChange?.action === 'consolidate')?.requestChange?.into,
        saved.history.filter((h) => h.resolved).length,
      ],
      expected: [1, ['Newer choice', 'Unrelated', 'Which color?'], true, 'Saved findings.', 2, survivor.revision, 3],
    })
  })
})

test('Review uses a fresh assignment and grant and cannot answer a held approval', async () => {
  await withAssignment('Check a report.', async (store, id) => {
    await sample(store, id, 'Is the report complete?')
    const original = (await store.get(id))!
    const adjust = async (change: (w: WorkstreamRecord) => void) => {
      const work = (await store.get(id))!
      change(work)
      await store.put(work, work.revision)
    }
    const calls = reviewer(store, () => keep)
    await adjust((w) => {
      w.assignment!.awaitingGoAhead = true
    })
    await heartbeat(store)
    await adjust((w) => {
      delete w.assignment!.awaitingGoAhead
    })
    const review = store.requestReviewer!.review
    store.requestReviewer!.review = async (input, signal) => {
      const result = await review(input, signal)
      await adjust((w) => {
        w.state = 'paused'
      })
      return result
    }
    await heartbeat(store)
    const after = (await store.get(id))!
    assert({
      given: 'an explicit approach approval, then a pause while review is running',
      should: 'skip the approval entirely and discard the stale classification',
      actual: [calls(), after.state, after.history.length, after.assignment?.approvedDigest],
      expected: [1, 'paused', original.history.length, undefined],
    })
  })
})

test('A committed sample triggers review even before the next Heartbeat', async () => {
  await withAssignment('Check each item.', async (store, id) => {
    const calls = reviewer(store, () => keep)
    const run = await runAssignment({
      store,
      id,
      now,
      trigger: 'scheduled',
      draft: async () => ({
        summary: 'First check complete.',
        draft: 'A sample.',
        question: 'Keep the blue one?',
        category: 'decision',
        progress: { notes: 'Check the next item.' },
      }),
    })
    assert({
      given: 'a new question alongside a checkpoint',
      should: 'review it and leave the independent work ready',
      actual: [
        run.status,
        calls(),
        (await store.get(id))?.activities[0].state,
        (await open(store, id))[0]?.preview.category,
      ],
      expected: ['completed', 1, 'ready', 'decision'],
    })
  })
})

test('A verified completion can retire an obsolete question without completing any owner review', async () => {
  await withAssignment('Count the entries.', async (store, id) => {
    await sample(store, id, 'Where is the count?', 'question')
    const quote = 'Found four entries.'
    let reviews = 0
    store.requestReviewer = {
      active,
      build: async () => 'next',
      review: async ({ requests, evidence }) => {
        reviews++
        const [{ id }] = requests as { id: string }[]
        const [source] = evidence as { id: string }[]
        return {
          reviews: [
            {
              id,
              category: 'question',
              action: 'withdraw',
              quote,
              source: source.id,
              reason: 'The final result includes the count.',
            },
          ],
        }
      },
    }
    const run = await runAssignment({
      store,
      id,
      now,
      trigger: 'scheduled',
      draft: async () => ({ summary: quote, draft: quote, question: '' }),
      verifyAction: async () => ({
        satisfied: true,
        rationale: quote,
        artifactEvidence: [quote],
        sourceEvidence: [],
        missingInputs: [],
        requiresExternalResult: false,
        requiresOwnerReview: false,
      }),
    })
    const saved = (await store.get(id))!
    assert({
      given: 'an earlier question followed by a verified deliverable',
      should: 'review against that result while keeping the completion and the evidence',
      actual: [
        run.workProgress,
        reviews,
        saved.state,
        (await open(store, id)).length,
        saved.history.at(-1)?.requestChange?.quote,
        !!saved.assignment?.completedDigest,
        saved.assignment?.approvedDigest,
      ],
      expected: ['deliverable', 1, 'completed', 0, quote, true, undefined],
    })
  })
})

test('Daily scheduling limits preserve question review without releasing work or ignoring real failures', async () => {
  await withAssignment('Check the samples.', async (store, id) => {
    await sample(store, id, 'Which finish?')
    const calls = reviewer(store, () => keep)
    const work = (await store.get(id))!
    work.sky!.error = 'The latest attempt failed.'
    await store.put(work, work.revision)
    await heartbeat(store)
    const failed = calls()
    const limited = (await store.get(id))!
    limited.sky!.error = dailyEffortLimit
    await store.put(limited, limited.revision)
    const { queued } = await heartbeat(store)
    await heartbeat(store)
    const saved = (await store.get(id))!
    assert({
      given: 'an old request on a failed assignment and then a daily hold',
      should: 'review only during the hold, exactly once, without lifting it or scheduling execution',
      actual: [failed, calls(), queued, saved.sky!.error, (await open(store, id))[0].preview.category],
      expected: [0, 1, [], dailyEffortLimit, 'decision'],
    })
  })
})

test('Review of a legacy backlog retries a failed model call and covers subsequent batches', async () => {
  await withAssignment('Review the inventory.', async (store, id) => {
    for (let i = 0; i < 18; i++) await sample(store, id, 'Choose a finish for sample ' + i + '?')
    const calls = reviewer(store, () => keep)
    const original = store.requestReviewer!.review
    store.requestReviewer!.review = async () => {
      throw new Error('Temporarily offline.')
    }
    const failure = await heartbeat(store)
    const first = (await open(store, id)).length
    store.requestReviewer!.review = original
    await heartbeat(store)
    await heartbeat(store)
    await heartbeat(store)
    const remaining = await open(store, id)
    assert({
      given: 'more old requests than fit in one pass and an unavailable reviewer',
      should: 'leave the queue intact, classify every batch and stop when caught up',
      actual: [
        failure.blocked.length,
        first,
        calls(),
        remaining.filter(({ preview }) => preview.category === 'decision').length,
      ],
      expected: [1, 18, 2, 18],
    })
  })
})

test('An old steering note cannot supply evidence to close another decision', async () => {
  await withAssignment('Review the fixture list.', async (store, id) => {
    await sample(store, id, 'Use the first option?', 'decision')
    const before = await open(store, id)
    const work = (await store.get(id))!
    const quote = 'Show the first option in more detail.'
    work.history.push({
      id: 'note',
      at: now,
      actor: 'human',
      kind: 'steer',
      invitation: 'other',
      resolved: false,
      summary: quote,
    })
    await store.put(work, work.revision)
    reviewer(store, () => ({ ...keep, action: 'resolve', source: 'note', quote }))
    await heartbeat(store)
    assert({
      given: 'a review model that cites a note with no recorded answer',
      should: 'keep the original decision open at the same address',
      actual: (await open(store, id)).map((row) => row.revision),
      expected: [before[0].revision],
    })
  })
})

test('A question attached to product cards can go away without responding to a single card', async () => {
  await withAssignment('Check the sample catalog.', async (store, id) => {
    await sample(store, id, 'Should I include archived products?')
    const [run] = await store.runs(id)
    run.samples![0].products = ['Blue lamp', 'White lamp'].map((name) => ({
      name,
      seller: 'Example',
      price: '',
      match: '',
      concern: '',
      recommendation: '',
      folder: 'Samples',
    }))
    await store.putRun(run)
    const [original] = await open(store, id)
    const work = (await store.get(id))!
    const choice = { index: 0, choice: 'pass' as const }
    work.history.push({
      id: 'first',
      at: now,
      actor: 'human',
      kind: 'choose',
      selection: choice,
      invitation: original.revision,
      summary: 'Pass on the first lamp.',
    })
    await store.put(work, work.revision)
    const quote = 'Skip all archived products.'
    let source = 'first'
    reviewer(store, () => ({
      ...keep,
      action: 'resolve',
      source,
      quote: source === 'first' ? 'Pass on the first lamp.' : quote,
    }))
    await heartbeat(store)
    const [stillOpen] = await open(store, id)
    const changed = (await store.get(id))!
    source = 'scope'
    changed.history.push({
      id: source,
      at: now,
      actor: 'human',
      kind: 'steer',
      summary: quote,
      invitation: 'another',
      feedback: { scope: 'item', answered: true, next: 'Use the answer.' },
    })
    await store.put(changed, changed.revision)
    await heartbeat(store)
    const [saved] = await open(store, id)
    assert({
      given: 'one recorded choice, followed separately by an owner clarification',
      should: 'retire only the question, retaining the report, the card addresses and the original choice',
      actual: [
        stillOpen.preview.question,
        saved.preview.question,
        saved.revision === original.revision,
        saved.preview.report,
        saved.products?.length,
        (await store.get(id))!.history.filter((h) => h.selection).map((h) => h.selection),
      ],
      expected: [original.preview.question, undefined, true, 'Saved findings.', 2, [choice]],
    })
  })
})

test('Only a supported resolution can release a blocking question and an outstanding action takes precedence', async () => {
  await withAssignment('Prepare a summary.', async (store, id) => {
    const work = (await store.get(id))!
    const question = 'Which quarter?'
    work.activities[0].state = 'waiting'
    work.activities[0].waitingFor = question
    work.sky!.waitingFor = question
    const reply = 'Use the second quarter.'
    work.history.push(
      { actor: 'sky', id: 'ask', kind: 'reviewed', operationId: 'initial', summary: question, at: now },
      {
        actor: 'human',
        id: 'feedback',
        kind: 'steer',
        summary: reply,
        at: now,
        feedback: { scope: 'item', answered: true, next: 'Use the answer.' },
      },
    )
    await store.put(work, work.revision)
    const journal = (state: string) =>
      writeFile(
        join(store.stateDir, id + '.actions.json'),
        JSON.stringify({
          brief: work.assignment!.requestHash,
          entries: [{ key: 'action', op: 'send', target: 'Example', state, requiresExecution: true }],
        }),
      )
    const calls = reviewer(store, () => ({
      action: 'resolve',
      category: 'question',
      source: 'feedback',
      quote: reply,
      reason: 'The owner specified the quarter.',
    }))
    await journal('pending')
    const held = await heartbeat(store)
    await journal('unconfirmed')
    const uncertain = await heartbeat(store)
    await journal('declined')
    const result = await heartbeat(store)
    const next = (await store.get(id))!
    assert({
      given: 'a pending action, an uncertain outcome and finally a recorded denial alongside the answer',
      should: 'only queue a fresh project check after the action is settled, without faking approval or an owner turn',
      actual: [
        calls(),
        held.queued.length,
        uncertain.queued.length,
        result.queued.length,
        next.activities[0].state,
        next.activities[0].waitingFor,
        next.assignment?.approvedDigest,
        next.history.at(-1)?.actor,
        next.history.at(-1)?.inReplyTo,
      ],
      expected: [1, 0, 0, 1, 'ready', '', undefined, 'sky', question],
    })
  })
})

const legacyReview = ' Please review the evidence and any changes before authorizing further work.'
const gap = 'Missing observation.'

async function pendingDiagnosis(store: WorkstreamStore, waiting: string) {
  const incident = hash('sample-incident')
  const { id } = await acceptAssignment(
    { store, now: () => now, planDay: async (key) => (await store.get(key))! },
    { requestId: 'health:' + incident, title: 'Inspect sample worker', brief: 'Investigate the worker.' },
    {
      sourceId: 'health',
      repairIncident: incident,
      reason: 'Worker stopped.',
      askFirst: false,
      profile,
      heartbeat: 'Inspect the worker.',
    },
  )
  const work = (await store.get(id))!
  work.activities[0].state = 'waiting'
  work.activities[0].waitingFor = waiting
  await store.put(work, work.revision)
  await writeFile(join(store.stateDir, 'agent-migrations.json'), '{"version":3}')
  await migrateAgentState(store)
  const file = join(store.stateDir, id + '.terminal.json')
  const journal = (changes: string[], check?: string[], rollback?: string) => {
    const entry = (items: string[], undo?: string) => ({
      attempt: 0,
      mission: { objective: 'Inspect the worker.' },
      result: {
        outcome: 'partial',
        report: 'Inspected worker logs.',
        changes: items,
        rollback: undo,
        checks: [],
        evidence: [],
        outstanding: [gap],
      },
    })
    return writeFile(
      file,
      JSON.stringify({
        key: hash(JSON.stringify([id, work.assignment!.requestHash])),
        missions: check
          ? [entry(changes), { ...entry(check, rollback), verificationOf: 'diagnosis' }]
          : [entry(changes, rollback)],
      }),
    )
  }
  return { id, file, journal }
}

test('Recovered operations retire legacy diagnosis questions only when the journal is read-only', async () => {
  await withAssignment('Check a catalog.', async (store) => {
    const waiting = gap + legacyReview
    const { id, journal } = await pendingDiagnosis(store, waiting)
    await journal([])
    store.operationStatus = async () => ({ state: 'unknown', reason: 'No proof.' })
    const missing = await heartbeat(store)
    await journal(['Edited a setting.'])
    store.operationStatus = async () => ({ state: 'recovered', evidence: 'The original worker succeeded.' })
    const changed = await heartbeat(store)
    const held = (await store.get(id))!
    await journal([])
    const verified = await heartbeat(store)
    const result = (await store.get(id))!
    assert({
      given:
        'a legacy repair question, first without proof, then with a possible write, then with a verified read-only diagnosis',
      should: 'requeue only the last case for independent checking and preserve the original question',
      actual: [
        held.assignment?.requestCategory,
        held.activities[0].waitingFor,
        missing.queued.length,
        changed.queued.length,
        verified.queued.length,
        result.activities[0].state,
        result.history.at(-1)?.inReplyTo,
        result.assignment?.approvedDigest,
      ],
      expected: ['problem', waiting, 0, 0, 1, 'ready', waiting, undefined],
    })
  })
})

test('A saved output log question can reach verified completion without another terminal run', async () => {
  const log = '/tmp/pi-bash-1234567890abcdef.log'
  const evidence = 'The worker completed its original operation.'
  const guest = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const lock = spyOn(activity, 'betweenUpdates').mockImplementation(async (run) => run())
  const delegate = spyOn(terminal, 'delegateToTerminalAgent').mockRejectedValue(new Error('Unexpected terminal run'))
  try {
    for (const check of [false, true]) {
      await withAssignment('Check a catalog.', async (store) => {
        const question = check
          ? 'The read-only verification reported changes. Should the recorded changes be kept or undone?'
          : 'The read-only diagnosis reported changes.' + legacyReview
        const { id, file, journal } = await pendingDiagnosis(store, question)
        const output = ['Pi automatically saved full command output to ' + log]
        const save = (changes: string[], undo?: string) =>
          check ? journal([], changes, undo) : journal(changes, undefined, undo)
        await save(output)
        store.operationStatus = async () => ({ state: 'unknown', reason: 'No retry yet.' })
        const missing = await heartbeat(store)
        store.operationStatus = async () => ({ state: 'recovered', evidence })
        await save([...output, 'Changed the worker configuration.'])
        const mixed = await heartbeat(store)
        await save(output, 'Restore the original worker settings from the backup.')
        const rollback = await heartbeat(store)
        await save(output, 'No rollback required. If a fix is applied later, revert the patch.')
        const before = await readFile(file, 'utf8')
        const verified = await heartbeat(store)
        const queued = (await store.get(id))!
        const repeated = await heartbeat(store)
        const run = await runAssignment({
          store,
          id,
          now,
          trigger: 'scheduled',
          verifyAction: async () => ({
            satisfied: true,
            requiresOwnerReview: false,
            rationale: evidence,
            artifactEvidence: [evidence],
            missingInputs: [],
            requiresExternalResult: false,
            sourceEvidence: [
              { sourceId: 'health', quote: queued.intent.split('\n')[0] },
              { sourceId: 'terminal-1', quote: 'Inspected worker logs.' },
              ...(check ? [{ sourceId: 'terminal-2', quote: 'Inspected worker logs.' }] : []),
              { sourceId: 'independent-check', quote: evidence },
            ],
          }),
        })
        const finished = (await store.get(id))!
        assert({
          given: 'a saved diagnostic output question, verified recovery and an independent review',
          should: 'withdraw once, retain the original journal and finish without a second mission or owner approval',
          actual: [
            missing.queued.length,
            mixed.queued.length,
            rollback.queued.length,
            verified.queued.length,
            repeated.queued.length,
            queued.history.at(-1)?.requestChange?.action,
            queued.history.at(-1)?.inReplyTo,
            queued.assignment?.approvedDigest,
            run.status,
            finished.state,
            delegate.mock.calls.length,
            (await readFile(file, 'utf8')) === before,
          ],
          expected: [0, 0, 0, 1, 0, 'withdraw', question, undefined, 'completed', 'completed', 0, true],
        })
      })
    }
  } finally {
    delegate.mockRestore()
    lock.mockRestore()
    guest.mockRestore()
  }
})
