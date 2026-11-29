import { APICallError } from 'ai'
import { assert, test } from '#test'
import { prepareSuggestions } from './ai.ts'
import type { JournalCandidate } from './types.ts'

const suggestion: JournalCandidate = {
  title: 'Rehearsal',
  question: 'What would you change at the next rehearsal?',
  observation: '',
  sources: [],
}

test('curation retries a transient provider failure, timeout or empty verified result with a shorter request', async () => {
  for (const first of ['temporary', 'timeout', 'empty']) {
    const passes: boolean[] = []
    const stages: string[] = []
    const questions = await prepareSuggestions(
      async (compact) => {
        passes.push(compact)
        if (compact) return [suggestion]
        if (first === 'timeout') throw new DOMException('Timed out', 'TimeoutError')
        if (first === 'temporary')
          throw new APICallError({
            message: 'Unavailable',
            statusCode: 503,
            url: 'https://example.com',
            requestBodyValues: {},
          })
        return []
      },
      async (stage) => {
        stages.push(stage)
      },
    )
    assert({
      given: `a first pass ending in ${first}`,
      should: 'publish the retry progress and return the distinct question from the second pass',
      actual: [passes, stages.length, questions],
      expected: [[false, true], 1, [suggestion]],
    })
  }
})

test('curation surfaces a configuration failure immediately and exhausts an empty result only once', async () => {
  for (const [failure, expectedPasses] of [
    ['configuration', 1],
    ['empty', 2],
  ] as const) {
    let attempts = 0
    const error = await prepareSuggestions(
      async () => {
        attempts++
        if (failure === 'configuration') throw new Error('Connect an AI provider.')
        return []
      },
      async () => {},
    ).then(
      () => '',
      (cause: Error) => cause.message,
    )
    assert({
      given: failure,
      should: 'return an actionable error and bound the number of calls',
      actual: [
        attempts,
        failure === 'configuration' ? error === 'Connect an AI provider.' : error.includes('Try again'),
      ],
      expected: [expectedPasses, true],
    })
  }
})
