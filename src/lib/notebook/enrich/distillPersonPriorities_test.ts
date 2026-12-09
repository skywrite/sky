import { PRIORITIES_SECTION } from '#shared/models/Person/format.ts'
import { withoutPriorities } from '#shared/models/Person/priorities.ts'
import { applyOpsToMarkdown } from '#shared/models/Person/write.ts'
import { assert, test } from '#test'
import { priorityEdits } from './distillPersonPriorities.ts'

test('A supported inference can later be confirmed without changing ordinary facts', () => {
  const name = 'Jane Doe'
  const subjects = [{ name, path: 'people/Jane-Doe.md' }]
  const original =
    '---\nname: Jane Doe\n---\n\n# Jane Doe\n\n## Background\n\n- Leads the Atlas team.\n\n```md\n## What This Person Cares About\n```\n'
  const inferred = {
    name,
    basis: 'inferred' as const,
    priority: 'Values recoverability',
    quote: 'show the rollback plan',
    old: null,
  }
  const proposals = priorityEdits(
    [inferred, { ...inferred, quote: 'a suggestion only the assistant made' }, { ...inferred, name: 'Someone Else' }],
    subjects,
    ['At every review Jane says “show the rollback plan”.'],
  )
  const first = applyOpsToMarkdown(original, proposals[0]!.ops, name, '2026-01-01')
  const line = 'Inferred: Values recoverability (“show the rollback plan”)'
  const repeat = applyOpsToMarkdown(first.markdown, proposals[0]!.ops, name, '2026-01-02')
  const repeatedWithNewEvidence = priorityEdits([{ ...inferred, quote: 'plan the rollback' }], subjects, [
    'Jane consistently says “plan the rollback”.',
  ])
  const confirmation = priorityEdits(
    [
      {
        ...inferred,
        basis: 'stated',
        quote: 'recoverability comes first',
        old: line,
      },
    ],
    subjects,
    ['Jane Doe: For releases, recoverability comes first.'],
  )
  const next = applyOpsToMarkdown(first.markdown, confirmation[0]!.ops, name, '2026-01-03')
  assert({
    given: 'an older profile, a reported pattern, a repeated extraction, and a later explicit confirmation',
    should: 'save only the supported inference, skip its duplicate, and replace it with the confirmed priority',
    actual: [
      proposals.length,
      proposals[0]?.ops.length,
      first.markdown.includes(`## ${PRIORITIES_SECTION}\n\n- ${line}`),
      repeat.applied,
      applyOpsToMarkdown(first.markdown, repeatedWithNewEvidence[0]!.ops, name, '2026-01-02').applied,
      next.markdown.includes(line),
      next.markdown.includes('Stated: Values recoverability (“recoverability comes first”)'),
      withoutPriorities(next.markdown).includes('- Leads the Atlas team.'),
      withoutPriorities(next.markdown).includes('recoverability'),
    ],
    expected: [1, 1, true, 0, 0, false, true, true, false],
  })
})

test('The fact extractor keeps all text outside the actual priorities section verbatim', () => {
  const before = '---\r\nname: Jane Doe\r\n---\r\n# Jane Doe\r\n\r\n```md\r\n## What This Person Cares About\r\n```\r\n'
  const after = '## Notes\r\nA [reference][r].\r\n\r\n[r]: https://example.com\r\n'
  assert({
    given: 'a fenced example, a real priorities section with a subsection, and hand-written notes',
    should:
      'omit only the real section, including its evidence, retaining original line breaks and reference definitions',
    actual: withoutPriorities(
      before + '## What This Person Cares About\r\n### Evidence\r\n- A tentative priority.\r\n' + after,
    ),
    expected: before + after,
  })
})
