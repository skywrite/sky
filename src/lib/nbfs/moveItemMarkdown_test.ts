import { assert, test } from '#test'
import { copyDocumentMarkdown } from './moveItemMarkdown.ts'

test('copying a brief keeps its internal anchors, code and reference links while rebasing its relative paths', () => {
  const markdown = [
    '# Brief',
    '',
    'See [scope](#scope) and [outline][plan].',
    '',
    '[plan]: notes/outline.md "Outline"',
    '',
    '    [example](do-not-move.md)',
    '',
    '- Gather evidence',
    '  from [notes](meeting.md).',
    '',
    '> Read the brief',
    '> with [annotations](comments.md).',
    '',
  ].join('\n')
  const copy = copyDocumentMarkdown(markdown, '/days/monday/MI1.md', '/days/tuesday/MI2.md')
  assert({
    given: 'a brief with a reference definition, a code example and multiline lists and quotes',
    should: 'keep the Markdown structure and resolve external documents against the original folder',
    actual: copy,
    expected: [
      '# Brief',
      '',
      'See [scope](#scope) and [outline][plan].',
      '',
      '    [example](do-not-move.md)',
      '',
      '- Gather evidence',
      '  from [notes](../monday/meeting.md).',
      '',
      '> Read the brief',
      '> with [annotations](../monday/comments.md).',
      '',
      '[plan]: <../monday/notes/outline.md> "Outline"',
    ].join('\n'),
  })
})
