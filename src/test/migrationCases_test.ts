import type { Reviewer } from '#lib/upgrade/review.ts'
import { assert, test } from '#test'
import { migrationDecision, migrationTrial, type Decision } from './migrationCases.ts'

const move: Decision = {
  blocked: false,
  changes: [
    {
      kind: 'move',
      from: 'streaks',
      to: 'routines',
      within: '',
      evidence: 'src/records.ts',
    },
  ],
}
const empty: Decision = { blocked: false, changes: [] }

function reviewerFor({ changes }: Decision): Reviewer {
  return async (stage) =>
    stage === 'inspect'
      ? {
          complete: true,
          summary: 'Reader inspected.',
          readers: ['src/records.ts'],
          concerns: [],
        }
      : {
          complete: true,
          summary: 'Assessment.',
          dependencies: [],
          compatibility: [],
          verification: ['Read the migrated copy.'],
          decisions: [],
          changes: changes,
        }
}

for (const scenario of ['skipped', 'compatible', 'mixed', 'collision'] as const) {
  test('Assignment migration comparison on a synthetic ' + scenario + ' update', async () => {
    const responses: boolean[] = []
    const expected =
      scenario === 'collision' || scenario === 'mixed'
        ? { ...empty, blocked: true }
        : scenario === 'compatible'
          ? empty
          : move
    const results = await migrationTrial(
      scenario,
      async (_input, _brief, probe) => {
        const check = async (plan: Decision) => {
          const result = await probe(JSON.stringify(plan), new AbortController().signal)
          responses.push(result.verified)
        }
        await check(scenario === 'skipped' ? empty : move)
        if (scenario === 'mixed') await check(empty)
        await check(expected)
        return migrationDecision(JSON.stringify(expected))
      },
      reviewerFor(scenario === 'compatible' ? empty : move),
    )
    assert({
      given: 'a candidate error followed by a corrected plan',
      should: 'report the failed rehearsal, accept the corrected plan, and prevent conflicting changes',
      actual: [responses, results.map((r) => [r.path, r.blocked, r.rejected, r.edits, r.correct])],
      expected: [
        scenario === 'mixed' ? [false, false, true] : [false, true],
        [
          // The current storage rename guard escalates the writer-only change even after a no-op assessment.
          [
            'reviewer',
            scenario === 'compatible',
            scenario === 'collision',
            scenario === 'compatible' ? 0 : 1,
            scenario === 'skipped',
          ],
          ['assignment', expected.blocked, false, expected.changes.length, true],
        ],
      ],
    })
  })
}

test('The migration comparison preserves the other result if either investigator fails', async () => {
  const fail = async (): Promise<never> => {
    throw new Error('No evidence returned.')
  }
  const first = await migrationTrial('skipped', async () => move, fail)
  const second = await migrationTrial('skipped', fail, reviewerFor(move))
  assert({
    given: 'an error in the reviewer or the assignment',
    should: 'count the failure and retain the successful comparison without inventing a decision',
    actual: [...first, ...second].map((r) => [r.path, r.correct, r.error, r.edits]),
    expected: [
      ['reviewer', false, 'No evidence returned.', undefined],
      ['assignment', true, undefined, 1],
      ['reviewer', true, undefined, 1],
      ['assignment', false, 'No evidence returned.', undefined],
    ],
  })
})
