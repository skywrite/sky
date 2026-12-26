import { delegatedWork, verifiedCompletion } from '#lib/agents/types.ts'
import { assert, test } from '#test'
import { now, withAssignment } from '../../test/assignmentTrial.ts'
import { assignmentActions } from './assignmentActions.ts'
import { assignmentChecks } from './assignmentChecks.ts'
import { runWorkstream } from './runner.ts'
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

const automaticProfile = ['Research the catalog.', '### Approvals', delegatedWork, verifiedCompletion].join('\n\n')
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
          true,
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
        runWorkstream({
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
