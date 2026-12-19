import { examples } from '#lib/agents/outcomes.ts'
import { assert, test } from '#test'
import { suggestedPath } from './work.ts'

test('the first question distinguishes ongoing judgment, a routine and a single assignment', () => {
  for (const [destination, requests] of Object.entries({
    automation: [
      'I want a summary of my unread emails every morning.',
      'I want a fact-checked press release ready for my approval a week before every launch.',
      'When a new meeting ends, extract the action items.',
      'Send a weekly digest.',
      'Pull the latest numbers on Mondays.',
    ],
    chat: [
      'Draft a press release for our launch.',
      'I need a press release for our launch.',
      'I want you to review the proposal.',
      'Summarize this meeting.',
      'Please review the contract today.',
    ],
    agent: [
      ...Object.values(examples).map((i) => i.outcome),
      'Own customer relationships and send me a weekly report.',
      'Decide which launches deserve attention each month.',
      'I want someone responsible for our reputation in the media.',
      'Manage correspondence and review press opportunities for me.',
    ],
  })) {
    for (const request of requests)
      assert({
        given: request,
        should: 'suggest ' + destination,
        actual: suggestedPath(request),
        expected: destination,
      })
  }
})
