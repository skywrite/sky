import { assert, test } from '#test'
import { now, withAssignment } from '../../test/assignmentTrial.ts'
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
