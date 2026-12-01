import { assert, test } from '#test'
import { cardLine } from './cardLine.ts'

test('a card shows the first line of an outcome without its Markdown', () => {
  assert({
    given: 'a bulleted outcome with emphasis, a numbered one, plain prose, leading blank lines and nothing at all',
    should: 'give the first line as plain words',
    actual: [
      cardLine('- **The partner has signed** the pilot scope.\n- The pilot is live.'),
      cardLine('1. Send the `outline` to Jane Doe.\n2. Agree the scope.'),
      cardLine('The pilot is live for their team.'),
      cardLine('\n\n  All of these are true:\n\n- One.'),
      cardLine(''),
    ],
    expected: [
      'The partner has signed the pilot scope.',
      'Send the outline to Jane Doe.',
      'The pilot is live for their team.',
      'All of these are true:',
      '',
    ],
  })
})
