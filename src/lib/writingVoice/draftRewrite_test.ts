import { assert, test } from '#test'
import { formatRewriteInstruction } from './draftRewrite.ts'

test('formatRewriteInstruction keeps plain directions intact and scopes highlighted excerpts', () => {
  assert({
    given: 'a plain direction without a selection',
    should: 'use the trimmed direction for both the model and saved history',
    actual: formatRewriteInstruction('  Make it shorter  '),
    expected: { modelInstruction: 'Make it shorter', ownerDirection: 'Make it shorter' },
  })
  const scoped = formatRewriteInstruction('Make this tighter', 'We are running load tests over the next two days.')
  assert({
    given: 'a direction scoped to a selected phrase',
    should: 'instruct Ghostwriter to focus on the excerpt while keeping history concise',
    actual: [
      scoped.modelInstruction.includes('"We are running load tests over the next two days."'),
      scoped.modelInstruction.includes('Direction: Make this tighter'),
      scoped.ownerDirection,
    ],
    expected: [true, true, 'Make this tighter (on “We are running load tests over the next two days.”)'],
  })
  const long = 'a'.repeat(160)
  assert({
    given: 'a very long selected excerpt',
    should: 'truncate the saved direction summary while preserving the full excerpt for Ghostwriter',
    actual: [
      formatRewriteInstruction('Tighten', long).modelInstruction.includes(long),
      formatRewriteInstruction('Tighten', long).ownerDirection.length < 150,
    ],
    expected: [true, true],
  })
})
