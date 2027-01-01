import { assert, test } from '#test'
import { countGuideStructure, diffMarkdownBlocks, wordCharDiffHtml, wordDelta } from './rulesDiff.ts'

test('wordCharDiffHtml highlights word swaps and refines punctuation or stem edits to characters', () => {
  const swapped = wordCharDiffHtml(
    '**Sign-offs:** Close external emails with "Best," and your first name.',
    '**Sign-offs:** Close colleague emails with "Thanks," and your first name.',
  )
  const refined = wordCharDiffHtml('Keep email concise.', 'Keep emails concise.')
  const dash = wordCharDiffHtml('Use em dash — here.', 'Use spaced hyphen - here.')
  assert({
    given: 'word replacements, pluralization, and punctuation changes in writing rules',
    should: 'produce inline <del> and <ins> spans without leaking raw bold markers',
    actual: [
      swapped.includes('<del>external</del><ins>colleague</ins>'),
      swapped.includes('<del>Best</del><ins>Thanks</ins>'),
      swapped.includes('**'),
      refined.includes('email<ins>s</ins>'),
      dash.includes('<del>em dash —</del><ins>spaced hyphen -</ins>'),
    ],
    expected: [true, true, false, true, true],
  })
})

test('diffMarkdownBlocks matches modified bullets in place and wordDelta counts real word changes', () => {
  const before = `# Writing rules

- **Openings:** Skip "Hope you are well" in emails.
- **Slack:** Keep messages brief.`
  const after = `# Writing rules

## Email

- **Openings:** Skip "Hope you are well" in colleague emails.
- **Slack:** Keep messages brief.
- **Scheduling:** Offer two concrete time slots.`

  const blocks = diffMarkdownBlocks(before, after)
  const delta = wordDelta(before, after)
  const stats = countGuideStructure(after)

  assert({
    given: 'a Style Guide edit that adds a heading, modifies one bullet, and adds one bullet',
    should:
      'keep unchanged blocks eq, mark the heading and new bullet ins, diff the modified bullet in place, and report exact deltas',
    actual: [
      blocks.map((b) => [b.kind, b.status]),
      blocks.find((b) => b.status === 'mod')?.html.includes('<ins>colleague </ins>'),
      delta,
      stats,
    ],
    expected: [
      [
        ['h1', 'eq'],
        ['h2', 'ins'],
        ['li', 'mod'],
        ['li', 'eq'],
        ['li', 'ins'],
      ],
      true,
      { added: 8, removed: 0 },
      { rules: 3, headings: 1 },
    ],
  })
})
