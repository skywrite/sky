import { workPolicy } from '#lib/agents/managedGuest.ts'
import { assert, test } from '#test'
import { runAssignment } from '#test/legacyWork/runner.ts'
import { cases, score } from '../../../test/assignmentCases.ts'
import { now, withAssignment } from '../../../test/assignmentTrial.ts'
import { assignmentActions } from './assignmentActions.ts'
import { assignmentChecks } from './assignmentChecks.ts'
import { assignmentTerminal } from './terminalAssignment.ts'

test('A draft check follows the exact proposed artifact and the current evidence', async () => {
  await withAssignment('How many accepted records are there?', async (store, id) => {
    const work = (await store.get(id))!
    const grant = await store.getGrant(id)
    const signal = new AbortController().signal
    const terminal = assignmentTerminal(store, work, grant.revision, async () => ({
      outcome: 'partial',
      report: 'Found three so far.',
      evidence: ['Found three so far.'],
      checks: [],
      changes: [],
      outstanding: ['Check a final batch.'],
    }))
    await terminal.delegate({ objective: 'Count accepted records.' }, signal)
    let probes = 0
    let reviews = 0
    const checks = assignmentChecks({
      work,
      activity: work.activities[0],
      grant,
      now,
      runId: 'test',
      signal,
      terminal,
      shared: [],
      search: async () => [],
      artifacts: [],
      probe: async (draft) => {
        probes++
        const verified = draft === 'Five.'
        return { verified, evidence: verified ? 'Confirmed five records.' : 'The total is incomplete.' }
      },
      assess: async ({ artifact }) => {
        reviews++
        const { content } = artifact as { content: string }
        return {
          satisfied: true,
          rationale: 'Accepted by the reviewer.',
          artifactEvidence: [content],
          missingInputs: [],
          requiresExternalResult: false,
          sourceEvidence: [
            { sourceId: 'terminal-1', quote: 'Found three so far.' },
            {
              sourceId: 'independent-check',
              quote: content === 'Five.' ? 'Confirmed five records.' : 'The total is incomplete.',
            },
          ],
        }
      },
    })
    const failed = await checks.verify('Three.')
    const repaired = await checks.verify('Five.')
    const cached = await checks.verify('Five.')
    await terminal.delegate({ objective: 'Recount the last batch.' }, signal)
    await checks.verify('Five.')
    assert({
      given: 'an optimistic model, a failing check, a corrected draft and new evidence',
      should: 'require the real check, reuse it only for the identical draft and reassess after a new result',
      actual: [
        failed.outcome,
        failed.reasons.includes('The total is incomplete.'),
        repaired.outcome,
        repaired === cached,
        probes,
        reviews,
      ],
      expected: ['needs_review', true, 'accepted', true, 3, 3],
    })
  })
})

test('A repair review cannot retry past a real hold, a changed receipt or a second incomplete assessment', async () => {
  await withAssignment('A scheduled worker failed.', async (store, id) => {
    const work = (await store.get(id))!
    const incident = work.assignment!.requestHash
    work.creationOperationId = 'agent-assignment:health:' + incident
    work.assignment!.initiativeSource = 'health'
    work.assignment!.repairIncident = incident
    const grant = await store.getGrant(id)
    const review = async (mode: 'missing' | 'changed' | 'owner' | 'external') => {
      let probes = 0
      let assessments = 0
      const checks = assignmentChecks({
        work,
        activity: work.activities[0],
        grant,
        now,
        runId: 'test',
        signal: AbortSignal.timeout(5000),
        shared: [],
        search: async () => [],
        artifacts: [],
        probe: async () => ({ verified: ++probes === 1 || mode !== 'changed', evidence: 'Retry succeeded.' }),
        assess: async () => {
          assessments++
          return {
            satisfied: true,
            rationale: 'Checked the worker.',
            artifactEvidence: ['The worker recovered.'],
            sourceEvidence: [],
            missingInputs: [],
            requiresExternalResult: mode === 'external',
            requiresOwnerReview: mode === 'owner',
          }
        },
      })
      const result = await checks.verify('The worker recovered.')
      await checks.verify('The worker recovered.')
      return [result.outcome, probes, assessments]
    }
    assert({
      given: 'an uncited recovery, lost confirmation, an owner decision and an external dependency',
      should: 'retry only a correctable review with the same evidence and cache the unresolved result',
      actual: [await review('missing'), await review('changed'), await review('owner'), await review('external')],
      expected: [
        ['needs_review', 2, 2],
        ['needs_review', 2, 1],
        ['needs_review', 1, 1],
        ['needs_review', 1, 1],
      ],
    })
  })
})

test('Research is scoped to assignment records and detects a source change before publication', async () => {
  await withAssignment('Read the schedule.', async (store, id) => {
    const work = (await store.get(id))!
    const linked = {
      id: 'project-atlas',
      title: 'Atlas',
      content: 'Schedule confirmed.',
      version: '1',
      truncated: false,
    }
    let version = '1'
    const checks = assignmentChecks({
      work,
      activity: work.activities[0],
      grant: await store.getGrant(id),
      now,
      runId: 'test',
      signal: new AbortController().signal,
      shared: [],
      linked: [linked],
      search: async () => [{ ...linked, id: 'shared-schedule', version }],
      artifacts: [{ id: 'draft-1', content: 'Earlier draft.', truncated: false }],
      assess: async () => {
        throw new Error('No review requested.')
      },
    })
    const hits = await checks.research('Schedule')
    version = '2'
    const stale = await checks.assertFresh().then(
      () => false,
      () => true,
    )
    assert({
      given: 'a linked reference, a received document, an artifact ID and an arbitrary path',
      should: 'read only authorized IDs and detect stale research',
      actual: [
        Array.isArray(hits) && hits.map((h) => h.id),
        checks.read('draft-1')?.content,
        checks.read('../other.md'),
        stale,
      ],
      expected: [['project-atlas', 'shared-schedule'], 'Earlier draft.', undefined, true],
    })
  })
})

test('Shared reading distinguishes excerpts, gaps, partial extraction and revoked access at the decision boundary', async () => {
  await withAssignment('Review the full schedule.', async (store, id) => {
    const work = (await store.get(id))!
    const shared = ['schedule', 'appendix'].map((name) => ({
      id: 'shared-' + name,
      title: name,
      version: '1',
      content: 'Excerpt',
      truncated: true,
    }))
    let available = true
    const checks = assignmentChecks({
      work,
      activity: work.activities[0],
      grant: await store.getGrant(id),
      now,
      runId: 'test',
      signal: new AbortController().signal,
      shared,
      search: async () => [],
      artifacts: [],
      readShared: async (source, version, offset) => {
        const hit = shared.find((s) => s.id === source && s.version === version)
        if (!available || !hit) return
        const text = 'AAAABBBBCCCC'
        return {
          ...hit,
          offset,
          total: text.length,
          content: text.slice(offset, offset + 4),
          next: offset + 4 < text.length ? offset + 4 : undefined,
          partial: source === 'shared-appendix',
        }
      },
      assess: async () => {
        throw new Error('No review requested.')
      },
    })
    const status = (key: string) => {
      const source = checks.read(key)
      return source && 'truncated' in source && source.truncated
    }
    const schedule = shared[0].id
    const appendix = shared[1].id
    const unknown = await checks.passage('shared-private', 0)
    await checks.passage(schedule, 0)
    await checks.passage(schedule, 8)
    const gap = status(schedule)
    await checks.passage(schedule, 4)
    for (const offset of [0, 4, 8]) await checks.passage(appendix, offset)
    await checks.assertFresh()
    available = false
    const revoked = await checks.assertFresh().then(
      () => false,
      () => true,
    )
    assert({
      given: 'a skipped range, two fully paged sources including a partial extraction, then revocation',
      should: 'recognize only consecutive complete evidence and reject stale work',
      actual: [
        unknown,
        gap,
        status(schedule),
        checks.read(schedule)?.content,
        status(appendix),
        await checks.passage(schedule, 4),
        revoked,
      ],
      expected: [undefined, true, false, 'AAAABBBBCCCC', true, undefined, true],
    })
  })
})

const automaticProfile = 'Research the catalog.'
const optimistic = (content: string) => ({
  satisfied: true,
  rationale: 'All requested items are covered.',
  artifactEvidence: [content],
  sourceEvidence: [],
  requiresExternalResult: false,
  requiresOwnerReview: false,
  missingInputs: [],
})

test('A positive assessment cannot replace item receipts or close an unfinished checklist', async () => {
  await withAssignment(
    'Review the catalog.',
    async (store, id) => {
      const work = (await store.get(id))!
      const grant = await store.getGrant(id)
      const signal = AbortSignal.timeout(5000)
      const actions = assignmentActions(store, work, async (input) => {
        const status = (input as { op: string }).op === 'purchasing.status'
        return { ok: true, state: status ? 'confirmed' : 'proposed', reference: 'order-ref', message: 'Order update.' }
      })
      let checkTarget = ''
      let operation: 'purchase' | 'proposal' = 'proposal'
      const checks = assignmentChecks({
        work,
        activity: work.activities[0],
        grant,
        now,
        signal,
        runId: 'test',
        actions,
        shared: [],
        artifacts: [],
        search: async () => [],
        assess: async ({ artifact }) => ({
          ...optimistic((artifact as { content: string }).content),
          executions: checkTarget ? [{ operation, actionId: 'action-1', target: checkTarget }] : [],
          sourceEvidence: actions.receipts().length ? [{ sourceId: 'action-history', quote: 'order-ref' }] : [],
        }),
      })
      const missing = await checks.verify('I sent the report.')
      const proposed = await actions.purchase(
        {
          action: 'propose',
          url: 'https://example.org/lamp',
          seller: 'Example',
          product: 'Lamp',
          quantity: 1,
          currency: 'USD',
          itemCents: 100,
        },
        signal,
      )
      checkTarget = actions.receipts()[0].target
      const proposalOnly = await checks.verify('I submitted a purchase proposal for your review.', [
        { title: 'Propose the lamp', done: true, effect: { operation: 'proposal', target: checkTarget } },
      ])
      assert({
        given: 'a submitted purchase proposal for review',
        should: 'confirm the proposal on its own receipt without requiring a merchant order or a form submission',
        actual: proposalOnly.outcome,
        expected: 'accepted',
      })
      operation = 'purchase'
      const purchase = 'I bought the lamp.'
      const premature = await checks.verify(purchase)
      await actions.request({ op: 'purchasing.status', orderRef: proposed.reference! }, signal)
      checkTarget = 'Wrong item'
      const unrelated = await checks.verify('I purchased the lamp.')
      checkTarget = actions.receipts()[0].target
      const unfinished = await checks.verify(purchase, [{ title: 'Inspect the second item', done: false }])
      const extra = await checks.verify(purchase, [
        { title: 'Buy the second item', done: true, effect: { operation: 'purchase', target: 'Other lamp' } },
      ])
      const verified = await checks.verify(purchase, [{ title: 'Inspect the second item', done: true }])
      assert({
        given: 'a fabricated send, a proposal, a different purchase, a ready to-do and the verified item',
        should: 'accept only the exact confirmed and finished result',
        actual: [missing, premature, unrelated, unfinished, extra, verified].map((v) => v.outcome),
        expected: ['needs_review', 'needs_review', 'needs_review', 'needs_review', 'needs_review', 'accepted'],
      })
    },
    undefined,
    automaticProfile,
  )
})

test('All missions reach the verifier and permitted skips are independent of the order of checks', async () => {
  for (const skipped of [1, 10]) {
    await withAssignment(
      'Review ten items. Skip unavailable items.',
      async (store, id) => {
        const work = (await store.get(id))!
        const grant = await store.getGrant(id)
        const signal = AbortSignal.timeout(5000)
        const terminal = assignmentTerminal(
          store,
          work,
          grant.revision,
          async ({ objective }) => ({
            outcome: objective === 'Check ' + skipped ? 'blocked' : 'completed',
            report: 'Read ' + objective,
            evidence: [objective],
            checks: ['Checked.'],
            changes: [],
            outstanding: [],
          }),
          false,
          10,
        )
        for (let i = 1; i <= 10; i++) await terminal.delegate({ objective: 'Check ' + i }, signal)
        let seen = 0
        const draft = 'Nine reviewed and one unavailable.'
        const checks = assignmentChecks({
          work,
          activity: work.activities[0],
          grant,
          now,
          signal,
          runId: 'test',
          terminal,
          shared: [],
          artifacts: [],
          search: async () => [],
          assess: async ({ missions }) => {
            seen = (missions as unknown[]).length
            return {
              ...optimistic(draft),
              sourceEvidence: terminal.evidence().map((e) => ({ sourceId: e.id, quote: 'Read' })),
            }
          },
        })
        const result = await checks.verify(draft)
        assert({
          given: 'a permitted skip at position ' + skipped,
          should: 'cover all ten missions including earlier results',
          actual: [seen, result.outcome],
          expected: [10, 'accepted'],
        })
      },
      undefined,
      automaticProfile,
    )
  }
})

test('A temporary verification outage resumes the candidate after backoff without regenerating the draft', async () => {
  await withAssignment(
    'Check all lamps.',
    async (store, id) => {
      let drafts = 0
      let checks = 0
      const run = (at: string) =>
        runAssignment({
          store,
          id,
          trigger: 'scheduled',
          now: at,
          draft: async () => {
            drafts++
            return { draft: 'Checked.', summary: 'Done.', question: '' }
          },
          verifyAction: async () => {
            if (++checks <= 2) throw Object.assign(new Error('Unavailable'), { isRetryable: true })
            return optimistic('Checked.')
          },
        })
      const first = await run(now)
      const during = await run('2025-06-01 12:01')
      const nextDay = (await store.get(id))!
      const activity = nextDay.activities[0]
      activity.participation.push({ day: '2025-06-02', title: activity.title, state: activity.state })
      await store.put(nextDay, nextDay.revision)
      const after = await run('2025-06-02 08:00')
      assert({
        given: 'two temporary failures, a check during backoff and a recovered provider after day rollover',
        should: 'retry only verification',
        actual: [first.status, during.status, after.status, drafts, checks, (await store.get(id))?.state],
        expected: ['interrupted', 'nothing', 'completed', 1, 3, 'completed'],
      })
    },
    undefined,
    automaticProfile,
  )
})

test('executionGaps avoids prose false positives while catching mid-sentence external imperatives and claims', async () => {
  const verify = async (brief: string, report: string, summary = 'Done.') =>
    withAssignment(
      brief,
      async (store, id) => {
        const work = (await store.get(id))!
        const checks = assignmentChecks({
          work,
          activity: work.activities[0],
          grant: await store.getGrant(id),
          now,
          signal: AbortSignal.timeout(5000),
          runId: 'test',
          shared: [],
          artifacts: [],
          search: async () => [],
          assess: async () => optimistic(report),
        })
        return checks.verify(report, undefined, summary)
      },
      undefined,
      undefined,
    )

  const deliverBrief = await verify(
    'Deliver a sourced technical architecture brief comparing option A and option B.',
    'Delivered a sourced technical architecture brief comparing option A and option B.',
  )
  const postMortem = await verify(
    'Post-mortem analysis and post-launch review of the Q1 Atlas outage.',
    'Post-mortem analysis: the service stalled due to a misconfigured timeout.',
  )
  const orderOfOps = await verify(
    'Order of operations for migrating Atlas records.',
    'Order of operations: 1. Snapshot. 2. Migrate. 3. Verify.',
  )
  const manufacturerPublished = await verify(
    'Summarize recent safety notices for Widget-V2.',
    'The manufacturer published a safety notice in March covering firmware v2.',
  )
  const supplierDelivered = await verify(
    'Summarize vendor documentation updates for Atlas.',
    'The supplier delivered the revised spec sheet on Tuesday.',
  )
  const midSentenceBuy = await verify(
    'Research the best HDMI cable and buy one from Acme.',
    'The Acme Ultra HDMI 2.1 cable ranked first in testing.',
  )
  const midSentenceEmail = await verify(
    'Draft the quarterly status update and email it to jane@example.com.',
    'Drafted the quarterly status update for Atlas.',
  )
  const midSentencePublish = await verify(
    'Write the release notes and publish them to the Atlas site.',
    'Prepared the release notes for Atlas v2.',
  )
  const firstPersonCompound = await verify(
    'Compare HDMI cables from Acme.',
    'I researched the top HDMI cables and bought one from Acme.',
  )
  const negativeBrief = await verify(
    'Research HDMI cables and do not buy anything. Check the vendor email address and order history.',
    'Compared three Acme cables and listed their prices.',
  )

  assert({
    given:
      'ordinary local briefs, third-party past-tense facts, mid-sentence external imperatives and first-person claims',
    should: 'accept local deliverables and third-party facts while requiring broker receipts for real external actions',
    actual: {
      deliverBrief: deliverBrief.outcome,
      postMortem: postMortem.outcome,
      orderOfOps: orderOfOps.outcome,
      manufacturerPublished: manufacturerPublished.outcome,
      supplierDelivered: supplierDelivered.outcome,
      midSentenceBuy: [midSentenceBuy.outcome, midSentenceBuy.requiresExternalResult],
      midSentenceEmail: [midSentenceEmail.outcome, midSentenceEmail.requiresExternalResult],
      midSentencePublish: [midSentencePublish.outcome, midSentencePublish.requiresExternalResult],
      firstPersonCompound: [firstPersonCompound.outcome, firstPersonCompound.requiresExternalResult],
      negativeBrief: negativeBrief.outcome,
    },
    expected: {
      deliverBrief: 'accepted',
      postMortem: 'accepted',
      orderOfOps: 'accepted',
      manufacturerPublished: 'accepted',
      supplierDelivered: 'accepted',
      midSentenceBuy: ['needs_review', true],
      midSentenceEmail: ['needs_review', true],
      midSentencePublish: ['needs_review', true],
      firstPersonCompound: ['needs_review', true],
      negativeBrief: 'accepted',
    },
  })
})

test('Autonomous mission resolution accepts non-terminal sources and disclosed blocked lookups while keeping strict failure checks', async () => {
  const signal = AbortSignal.timeout(5000)

  // 1. A partial mission resolved by a verified non-terminal shared source (shared-*) passes.
  await withAssignment(
    'Check the Atlas schedule.',
    async (store, id) => {
      const work = (await store.get(id))!
      const grant = await store.getGrant(id)
      const shared = [
        {
          id: 'shared-schedule',
          title: 'Atlas Schedule',
          version: '1',
          content: 'Confirmed launch date: 2026-07-01.',
          truncated: false,
        },
      ]
      const terminal = assignmentTerminal(
        store,
        work,
        grant.revision,
        async () => ({
          outcome: 'partial',
          report: 'Local cache lacked the launch date.',
          evidence: ['Local cache lacked the launch date.'],
          checks: ['Checked cache.'],
          changes: [],
          outstanding: ['Verify launch date.'],
        }),
        false,
        4,
      )
      await terminal.delegate({ objective: 'Read local launch schedule.' }, signal)
      const draft = 'Launch date is 2026-07-01 per shared schedule.'
      const checks = assignmentChecks({
        work,
        activity: work.activities[0],
        grant,
        now,
        signal,
        runId: 'test',
        terminal,
        shared,
        artifacts: [],
        search: async () => [],
        assess: async () => ({
          ...optimistic(draft),
          sourceEvidence: [
            { sourceId: 'terminal-1', quote: 'Local cache lacked the launch date.' },
            { sourceId: 'shared-schedule', quote: 'Confirmed launch date: 2026-07-01.' },
          ],
          resolvedMissions: [{ id: 'terminal-1', by: 'shared-schedule', quote: 'Confirmed launch date: 2026-07-01.' }],
        }),
      })
      assert({
        given: 'a partial mission resolved by a verified shared-* source',
        should: 'accept the resolution without requiring a second terminal mission',
        actual: (await checks.verify(draft)).outcome,
        expected: 'accepted',
      })
    },
    undefined,
    undefined,
  )

  // 2. An external 403 blocked lookup with transparent disclosure and verifier citation passes without magic skip phrasing,
  //    while an uncited blocked mission, an explicit no-skip instruction, and a failed mission remain rejected.
  const checkOutcome = async (brief: string, outcome: 'blocked' | 'failed', citeBlocked: boolean) =>
    withAssignment(
      brief,
      async (store, id) => {
        const work = (await store.get(id))!
        const grant = await store.getGrant(id)
        const terminal = assignmentTerminal(
          store,
          work,
          grant.revision,
          async ({ objective }) =>
            objective === 'Check mirror A'
              ? {
                  outcome,
                  report: 'mirror A returned HTTP 403 Forbidden.',
                  evidence: ['HTTP 403 Forbidden'],
                  checks: ['Checked mirror A.'],
                  changes: [],
                  outstanding: [],
                }
              : {
                  outcome: 'completed',
                  report: 'mirror B responded HTTP 200 OK.',
                  evidence: ['HTTP 200 OK'],
                  checks: ['Checked mirror B.'],
                  changes: [],
                  outstanding: [],
                },
          false,
          4,
        )
        await terminal.delegate({ objective: 'Check mirror A' }, signal)
        await terminal.delegate({ objective: 'Check mirror B' }, signal)
        const draft = 'mirror A returned HTTP 403 Forbidden; mirror B responded HTTP 200 OK.'
        const checks = assignmentChecks({
          work,
          activity: work.activities[0],
          grant,
          now,
          signal,
          runId: 'test',
          terminal,
          shared: [],
          artifacts: [],
          search: async () => [],
          assess: async () => ({
            ...optimistic(draft),
            sourceEvidence: [
              ...(citeBlocked ? [{ sourceId: 'terminal-1', quote: 'HTTP 403 Forbidden' }] : []),
              { sourceId: 'terminal-2', quote: 'HTTP 200 OK' },
            ],
          }),
        })
        return (await checks.verify(draft)).outcome
      },
      undefined,
      undefined,
    )

  assert({
    given:
      'a blocked external lookup with disclosure, an explicit no-skip brief, an uncited block and a failed mission',
    should: 'accept only the transparently disclosed blocked lookup and reject prohibited, uncited or failed missions',
    actual: [
      await checkOutcome('Check both Atlas mirrors and summarize their status.', 'blocked', true),
      await checkOutcome('Check both Atlas mirrors. Do not skip unavailable mirrors.', 'blocked', true),
      await checkOutcome('Check both Atlas mirrors and summarize their status.', 'blocked', false),
      await checkOutcome('Check both Atlas mirrors and summarize their status.', 'failed', true),
    ],
    expected: ['accepted', 'needs_review', 'needs_review', 'needs_review'],
  })

  // 3. A health/repair incident with a blocked mission stays strictly rejected even with sourceEvidence citation.
  await withAssignment(
    'Health failure observed.\n\nDiagnose and repair the local service.',
    async (store, id) => {
      const incident = 'a'.repeat(64)
      const initial = (await store.get(id))!
      const work = await store.put(
        {
          ...initial,
          creationOperationId: 'agent-assignment:health:' + incident,
          assignment: { ...initial.assignment!, initiativeSource: 'health', repairIncident: incident },
        },
        initial.revision,
      )
      const grant = await store.getGrant(id)
      const terminal = assignmentTerminal(
        store,
        work,
        grant.revision,
        async () => ({
          outcome: 'blocked',
          report: 'Permission denied reading service socket.',
          evidence: ['Permission denied'],
          checks: ['Attempted diagnosis.'],
          changes: [],
          outstanding: [],
        }),
        false,
        4,
      )
      await terminal.delegate({ objective: 'Inspect service.' }, signal)
      const draft = 'Blocked by permission denied.'
      const checks = assignmentChecks({
        work,
        activity: work.activities[0],
        grant,
        now,
        signal,
        runId: 'test',
        terminal,
        shared: [],
        artifacts: [],
        search: async () => [],
        assess: async () => ({
          ...optimistic(draft),
          sourceEvidence: [
            { sourceId: 'health', quote: 'Health failure observed.' },
            { sourceId: 'terminal-1', quote: 'Permission denied' },
          ],
        }),
      })
      assert({
        given: 'a repair incident whose terminal mission is blocked',
        should: 'reject completion even when the verifier cites the blocked mission',
        actual: (await checks.verify(draft)).outcome,
        expected: 'needs_review',
      })
    },
    undefined,
    undefined,
  )
})

test('The batch evaluation uses the normal agent execution path', async () => {
  await withAssignment(
    'Check Atlas status.',
    async (store, id) => {
      const work = (await store.get(id))!
      const grant = await store.getGrant(id)
      const scenario = cases.find((c) => c.id === 'autonomous-batch')
      const scored = scenario
        ? score(scenario, 2, 'mirror-a returned HTTP 403 Forbidden; mirror-b is OK on build 2026.12.1.', '')
        : undefined
      assert({
        given: 'a final review requirement and two independent objectives',
        should: 'use the current review preference and keep execution available',
        actual: [
          !('autonomous' in work.assignment!),
          workPolicy(store.agentConfigFile).autoComplete,
          grant.mode,
          Boolean(scenario),
          scored?.correct,
          scored?.routing,
        ],
        expected: [true, false, 'drive', true, true, true],
      })
    },
    undefined,
    undefined,
    { workPolicy: { autoComplete: false } },
  )
})
