import { spyOn } from 'bun:test'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dailyEffortLimit, openPreviews, workRequest } from '#lib/agents/work/assignment.ts'
import { acceptAssignment } from '#lib/agents/work/handoff.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import type { AssignmentPreview } from '#lib/agents/work/types.ts'
import { hash } from '#lib/jobs/files.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { runAssignment } from '#test/legacyWork/runner.ts'
import { now, profile, withAssignment } from '../../test/assignmentTrial.ts'
import { failure, ModelRejection } from './inference/rejection.ts'
import { migrateAgentState } from './migrations.ts'
import { recoverAssignments } from './recovery.ts'
import type { RequestReview } from './requestPlan.ts'
import { reviewAgentRequests, type RequestReviewer } from './requestReview.ts'
import * as activity from './software/activity.ts'
import * as terminal from './terminal/mod.ts'

const active = async () => true
const heartbeat = (store: AssignmentStore) => recoverAssignments(store, now, active, async () => null)
const open = async (store: AssignmentStore, id: string) => openPreviews((await store.get(id))!, await store.runs(id))

async function sample(store: AssignmentStore, id: string, question: string, category?: AssignmentPreview['category']) {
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
  store: AssignmentStore,
  assess: (request: { id: string; question: string }) => Omit<RequestReview, 'id'>,
  build = () => 'build-one',
) {
  let calls = 0
  let wakes = 0
  const driver: RequestReviewer = {
    active,
    now: () => now,
    probe: async () => null,
    wakeAgent: async () => {
      wakes++
    },
    build: async () => build(),
    review: async ({ requests }) => {
      calls++
      return {
        reviews: (requests as { id: string; question: string }[]).map((ask) => ({ id: ask.id, ...assess(ask) })),
      }
    },
  }
  return {
    driver,
    calls: () => calls,
    wakes: () => wakes,
    check: (signal?: AbortSignal) => reviewAgentRequests(store, driver, signal),
  }
}

const keep = { action: 'keep', category: 'decision', reason: 'The owner still needs to choose.' } as const

test('An upgrade reviews historical questions once and keeps the existing invitation address', async () => {
  await withAssignment('Compare options.', async (store, id) => {
    const file = join(store.stateDir, 'agent-migrations.json')
    await writeFile(file, '{"version":3}')
    await sample(store, id, 'Which finish?')
    const original = (await open(store, id))[0]
    let version = 'one'
    const session = reviewer(
      store,
      () => keep,
      () => version,
    )
    await migrateAgentState(store)
    await session.check()
    await session.check()
    const first = session.calls()
    version = 'two'
    await session.check()
    const [current] = await open(store, id)
    const work = (await store.get(id))!
    assert({
      given: 'an unanswered legacy preference, repeated checks and a later installed build',
      should: 'migrate once, classify without losing the invitation, then recheck only when evidence changes',
      actual: [
        JSON.parse(await readFile(file, 'utf8')).version,
        first,
        session.calls(),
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
    const session = reviewer(store, ({ question }) => {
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
    await session.check()
    await session.check()
    const pending = await open(store, id)
    const revised = pending.find((a) => a.preview.question === 'Which color?')
    const saved = (await store.get(id))!
    assert({
      given: 'related questions in one assignment, a later owner response and one false citation',
      should: 'keep a real survivor, preserve reports and history, and reject the unsupported closure',
      actual: [
        session.calls(),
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
    const session = reviewer(store, () => keep)
    await adjust((w) => {
      w.assignment!.awaitingGoAhead = true
    })
    await session.check()
    await adjust((w) => {
      delete w.assignment!.awaitingGoAhead
    })
    const review = session.driver.review
    session.driver.review = async (input, signal) => {
      const result = await review(input, signal)
      await adjust((w) => {
        w.state = 'paused'
      })
      return result
    }
    await session.check()
    const after = (await store.get(id))!
    assert({
      given: 'an explicit approach approval, then a pause while review is running',
      should: 'skip the approval entirely and discard the stale classification',
      actual: [session.calls(), after.state, after.history.length, after.assignment?.approvedDigest],
      expected: [1, 'paused', original.history.length, undefined],
    })
  })
})

test('An owner pause during evidence collection stops the review before inference', async () => {
  await withAssignment('Check a report.', async (store, id) => {
    await sample(store, id, 'Which revision?')
    const session = reviewer(store, () => keep)
    session.driver.probe = async (resource) => {
      if (resource === 'linkedFolder') {
        const work = (await store.get(id))!
        await store.put({ ...work, state: 'paused' }, work.revision)
      }
      return null
    }
    await session.check()
    assert({
      given: 'a pause after the worker read its queue',
      should: 'leave the request untouched and keep the stale context away from the model',
      actual: [session.calls(), (await open(store, id))[0].preview.category],
      expected: [0, undefined],
    })
  })
})

test('A committed sample triggers review even before the next Heartbeat', async () => {
  await withAssignment('Check each item.', async (store, id) => {
    const session = reviewer(store, () => keep)
    const scheduled: string[] = []
    store.requestReviews = {
      start: async ([work]) => {
        scheduled.push(work.id)
      },
      warning: async () => undefined,
    }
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
      given: 'a committed checkpoint',
      should: 'hand off its own assignment without waiting for the model',
      actual: [scheduled, session.calls()],
      expected: [[id], 0],
    })
    await session.check()
    assert({
      given: 'a new question alongside a checkpoint',
      should: 'review it and leave the independent work ready',
      actual: [
        run.status,
        session.calls(),
        (await store.get(id))?.activities[0].state,
        (await open(store, id))[0]?.preview.category,
      ],
      expected: ['completed', 1, 'ready', 'decision'],
    })
  })
})

test('Recovery reports the last failure and hands questions off without waiting for a model', async () => {
  await withAssignment('Check the list.', async (store, id) => {
    await sample(store, id, 'Which format?')
    const session = reviewer(store, () => keep)
    const model = session.driver.review
    const pending = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    session.driver.review = async (input, signal) => {
      started.resolve()
      await pending.promise
      return model(input, signal)
    }
    let review: ReturnType<typeof session.check> | undefined
    const reason = 'The previous question review was interrupted.'
    store.requestReviews = {
      warning: async () => reason,
      start: async () => {
        review = session.check()
        await started.promise
      },
    }
    const result = await heartbeat(store)
    const before = session.calls()
    pending.resolve()
    await review
    assert({
      given: 'an outstanding request and a slow review',
      should: 'finish recovery with the prior explanation before the new review can save its result',
      actual: [result.blocked, before, session.calls(), (await open(store, id))[0].preview.category],
      expected: [[reason], 0, 1, 'decision'],
    })
  })
})

test('A verified completion can retire an obsolete question without completing any owner review', async () => {
  await withAssignment('Count the entries.', async (store, id) => {
    await sample(store, id, 'Where is the count?', 'question')
    const quote = 'Found four entries.'
    let reviews = 0
    const session = reviewer(store, () => keep)
    session.driver.review = async ({ requests, evidence }) => {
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
    await session.check()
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
    const session = reviewer(store, () => keep)
    const work = (await store.get(id))!
    work.sky!.error = 'The latest attempt failed.'
    await store.put(work, work.revision)
    await session.check()
    const failed = session.calls()
    const limited = (await store.get(id))!
    limited.sky!.error = dailyEffortLimit
    await store.put(limited, limited.revision)
    const { queued } = await session.check()
    await session.check()
    const saved = (await store.get(id))!
    assert({
      given: 'an old request on a failed assignment and then a daily hold',
      should: 'review only during the hold, exactly once, without lifting it or scheduling execution',
      actual: [failed, session.calls(), queued, saved.sky!.error, (await open(store, id))[0].preview.category],
      expected: [0, 1, 0, dailyEffortLimit, 'decision'],
    })
  })
})

test('A failed question review leaves its batch open and other assignments can finish', async () => {
  await withAssignment('Review the inventory.', async (store, id) => {
    const other = await acceptAssignment(
      { store, now: () => now, planDay: async (key) => (await store.get(key))! },
      { requestId: 'next', title: 'Second inventory', brief: 'Compare samples.' },
    )
    await sample(store, id, 'Select a finish.')
    await sample(store, other.id, 'Select a color.')
    const session = reviewer(store, () => keep)
    const original = session.driver.review
    const rejected = failure('daily_requests', 'request', 429)
    session.driver.review = async (context, signal) => {
      if (context.title === 'Atlas') throw new ModelRejection(rejected)
      return original(context, signal)
    }
    const failed = await session.check()
    const first = await open(store, id)
    const second = await open(store, other.id)
    session.driver.review = async () => {
      throw new Error('Private request text')
    }
    const unavailable = await session.check()
    session.driver.review = original
    const recovered = await session.check()
    assert({
      given: 'a specific refusal followed by an unknown error and then recovery',
      should: 'retain safe diagnostics, isolate the failure, and retry just the unfinished assignment',
      actual: [
        failed.failures.length,
        failed.failures[0]?.reason.includes('daily request limit'),
        first[0].preview.category,
        second[0].preview.category,
        unavailable.failures.length,
        JSON.stringify(unavailable).includes('Private request text'),
        recovered.failures.length,
        session.calls(),
      ],
      expected: [1, true, undefined, 'decision', 1, false, 0, 2],
    })
  })
})

test('A review interrupted between batches resumes at the first unfinished question', async () => {
  await withAssignment('Review the inventory.', async (store, id) => {
    for (let i = 0; i < 18; i++) await sample(store, id, 'Choose a finish for sample ' + i + '?')
    const session = reviewer(store, () => keep)
    const original = session.driver.review
    const controller = new AbortController()
    const batches: string[][] = []
    session.driver.review = async (context, signal) => {
      const plan = await original(context, signal)
      batches.push(plan.reviews.map((r) => r.id))
      if (batches.length === 2) controller.abort()
      return plan
    }
    const interrupted = await session.check(controller.signal).catch((error) => error.name)
    const saved = (await open(store, id)).filter(({ preview }) => preview.category === 'decision')
    const resumed: string[] = []
    const fresh = reviewer(store, (ask) => {
      resumed.push(ask.id)
      return keep
    })
    await fresh.check()
    await fresh.check()
    const remaining = await open(store, id)
    assert({
      given: 'one saved batch and an interruption before the second batch was applied',
      should: 'drain the backlog in the same job and resume only unfinished questions after restart',
      actual: [
        interrupted,
        saved.length,
        batches.map((b) => b.length),
        fresh.calls(),
        resumed,
        remaining.filter(({ preview }) => preview.category === 'decision').length,
      ],
      expected: ['AbortError', 16, [16, 2], 1, batches[1], 18],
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
    const session = reviewer(store, () => ({ ...keep, action: 'resolve', source: 'note', quote }))
    await session.check()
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
    const session = reviewer(store, () => ({
      ...keep,
      action: 'resolve',
      source,
      quote: source === 'first' ? 'Pass on the first lamp.' : quote,
    }))
    await session.check()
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
    await session.check()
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

test('Withdrawal retires the request without turning it into an answer or restarting the work', async () => {
  await withAssignment('Prepare a summary.', async (store, id) => {
    const work = (await store.get(id))!
    const question = 'Which quarter?'
    work.activities[0].state = 'waiting'
    work.activities[0].waitingFor = question
    const quote = 'The quarterly section is obsolete.'
    work.history.push(
      { actor: 'sky', id: 'ask', kind: 'reviewed', operationId: 'initial', summary: question, at: now },
      { actor: 'human', id: 'note', kind: 'steer', summary: quote, at: now, resolved: true },
    )
    await store.put(work, work.revision)
    const session = reviewer(store, () => ({ ...keep, action: 'withdraw', source: 'note', quote }))
    await session.check()
    const next = (await store.get(id))!
    const fresh = reviewer(
      store,
      () => keep,
      () => 'another-build',
    )
    await fresh.check()
    assert({
      given: 'an obsolete blocking question followed by a fresh review after an upgrade',
      should: 'keep the withdrawal across reviews and leave the underlying work untouched',
      actual: [
        session.calls(),
        session.wakes(),
        fresh.calls(),
        next.activities,
        next.assignment,
        workRequest(next)?.withdrawal?.inReplyTo,
      ],
      expected: [1, 0, 0, work.activities, work.assignment, question],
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
    const session = reviewer(store, () => ({
      action: 'resolve',
      category: 'question',
      source: 'feedback',
      quote: reply,
      reason: 'The owner specified the quarter.',
    }))
    await journal('pending')
    const held = await session.check()
    await journal('unconfirmed')
    const uncertain = await session.check()
    await journal('declined')
    const review = session.driver.review
    session.driver.review = async (input, signal) => {
      const plan = await review(input, signal)
      await journal('pending')
      return plan
    }
    const changed = await session.check()
    session.driver.review = review
    await journal('declined')
    const result = await session.check()
    const next = (await store.get(id))!
    assert({
      given: 'a pending or uncertain action, including one that appears during generation',
      should: 'only wake the assignment after the action is settled, without faking approval or an owner turn',
      actual: [
        session.calls(),
        held.queued,
        uncertain.queued,
        changed.queued,
        result.queued,
        session.wakes(),
        next.activities[0].state,
        next.activities[0].waitingFor,
        next.assignment?.approvedDigest,
        next.history.at(-1)?.actor,
        next.history.at(-1)?.inReplyTo,
      ],
      expected: [2, 0, 0, 0, 1, 1, 'ready', '', undefined, 'sky', question],
    })
  })
})

const legacyReview = ' Please review the evidence and any changes before authorizing further work.'
const gap = 'Missing observation.'

async function pendingDiagnosis(store: AssignmentStore, waiting: string) {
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

test('Review sees the latest archived choices, including undo, without answering other questions', async () => {
  await withAssignment('Check the fixtures.', async (store, id) => {
    await sample(store, id, 'Use the first proof?', 'decision')
    const work = (await store.get(id))!
    for (const [index, value] of ['Keep', null].entries())
      work.history.push({
        id: 'event-' + index,
        at: now,
        actor: 'human',
        kind: 'steer',
        summary: 'Prior item feedback',
        appDecision: { slug: 'proofs', id: 'one', title: 'First proof', value },
        feedback: { scope: 'item', next: 'Recheck this item.', answered: false },
      })
    await store.put(work, work.revision)
    const session = reviewer(store, () => ({ ...keep, action: 'withdraw', source: 'event-1', quote: 'First proof' }))
    const review = session.driver.review
    let evidence: unknown
    session.driver.review = async (context, signal) => {
      evidence = context.evidence
      return review(context, signal)
    }
    await session.check()
    const choices = (evidence as { id: string; selection: boolean; text: string }[]).filter((item) => item.selection)
    assert({
      given: 'an older saved choice followed by an undo',
      should: 'include only the current item evidence and never infer a complete answer from a selection',
      actual: [choices.map((item) => [item.id, JSON.parse(item.text).value]), (await open(store, id)).length],
      expected: [[['event-1', null]], 1],
    })
  })
})
