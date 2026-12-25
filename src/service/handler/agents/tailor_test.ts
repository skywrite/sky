import { APICallError } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { characterRequest } from '#lib/agents/character.ts'
import { assert, test } from '#test'
import { suggestCharacters } from './character.ts'
import { interviewFailure, tailor } from './tailor.ts'

const input = {
  description: 'Keep track of vendor performance.',
  exchanges: [{ question: 'Who decides?', answer: 'I do.' }],
  finish: true,
}
const brief = {
  name: '',
  role: 'Vendor management',
  outcome: 'Improve vendor reliability.',
  responsibilities: 'Track delivery and quality.',
  success: 'Repeated delays surface before renewals.',
  approach: 'Ask the owner to decide.',
  personality: 'Be concise.',
}

const next = {
  brief,
  portraitSubject: 'unspecified',
  resources: [],
  reflection: 'You need help tracking suppliers.',
  question: 'Which suppliers?',
  progress: {
    settled: [{ label: 'Approvals', detail: 'The owner decides.' }],
    current: 'Suppliers',
    remaining: ['Reporting'],
  },
  choices: ['All suppliers', 'Critical suppliers'],
  multiple: false,
  destination: 'agent',
}

function response(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  }
}

test('the interview model receives the full conversation, producing a complete draft even on an early finish', async () => {
  const model = new MockLanguageModelV4({ doGenerate: response(JSON.stringify(next)) })
  const result = await tailor(input, new AbortController().signal, { model })
  const call = model.doGenerateCalls[0]!
  assert({
    given: 'a request for review while the model still has another question',
    should: 'send only the interview as data, expose no tools and respect the owner’s request to finish',
    actual: [
      model.doGenerateCalls.length,
      result.trace.attempts,
      result.trace.model === model.modelId,
      result.trace.prompt.length,
      call.prompt.filter((p) => p.role === 'user').map((p) => p.content),
      call.tools?.length ?? 0,
      result.brief,
      result.question,
      result.progress,
    ],
    expected: [
      1,
      1,
      true,
      12,
      [[{ type: 'text', text: JSON.stringify(input) }]],
      0,
      brief,
      '',
      { ...next.progress, current: '', remaining: [] },
    ],
  })
})

test('the interview can suggest folder operations but cannot supply a path or permissions', async () => {
  const resources = ['folder', 'subfolders', 'mkdir', 'move']
  const model = new MockLanguageModelV4({
    doGenerate: [
      response(JSON.stringify({ ...next, resources: [{ path: 'Samples', move: 'allow' }] })),
      response(JSON.stringify({ ...next, resources })),
    ],
  })
  const result = await tailor(input, new AbortController().signal, { model })
  assert({
    given: 'a model trying to set permissions followed by a valid suggestion',
    should: 'reject the grant and return only the needs on the final brief',
    actual: [result.trace.attempts, result.resources],
    expected: [2, resources],
  })
})

test('the agent identity prompt pairs a first name and portrait for the requested subject', async () => {
  const { role, outcome, personality } = brief
  const request = characterRequest.parse({ role, outcome, personality, subject: 'man', previous: ['atlas'] })
  const choice = { name: 'Victor', subject: 'man', description: 'forties, a short beard and an attentive gaze' }
  const choices = [
    { ...choice, subject: 'woman', name: 'Eleanor' },
    { ...choice, description: 'Androgynous adult, round glasses' },
    choice,
  ]
  const model = new MockLanguageModelV4({ doGenerate: response(JSON.stringify({ choices })) })
  const result = await suggestCharacters(request, new AbortController().signal, { model })
  const call = model.doGenerateCalls[0]!
  assert({
    given: 'a brief, a portrait preference and previous suggestions',
    should: 'generate text only from that context and keep only matching, usable pairs',
    actual: [
      call.prompt.filter((p) => p.role === 'user').map((p) => p.content),
      call.tools?.length ?? 0,
      result,
      characterRequest.safeParse({ ...request, subject: 'androgynous' }).success,
      characterRequest.safeParse({ ...request, photoRevision: 2 }).success,
    ],
    expected: [[[{ type: 'text', text: JSON.stringify(request) }]], 0, [choice], false, false],
  })
})

test('invalid structured output gets one recovery attempt, unusable suggestions do not discard a brief', async () => {
  const malformed = response('private incomplete response')
  const repaired = response(
    JSON.stringify({ ...next, choices: ['  All suppliers ', 'All suppliers', '', 'x'.repeat(161)] }),
  )
  const model = new MockLanguageModelV4({ doGenerate: [malformed, repaired] })
  const result = await tailor({ ...input, finish: false }, new AbortController().signal, { model })
  assert({
    given: 'an incomplete first response followed by duplicate and oversized choices',
    should: 'make one fresh attempt, keep the progress and only show usable choices',
    actual: [
      model.doGenerateCalls.length,
      result.trace.attempts,
      JSON.stringify(model.doGenerateCalls[1]?.prompt).includes('private incomplete response'),
      result.question,
      result.progress,
      result.choices,
    ],
    expected: [2, 2, false, next.question, next.progress, ['All suppliers']],
  })
})

test('retry and feedback depend on the type of failure', async () => {
  const outcomes: [string, number, boolean][] = []
  for (const statusCode of [401, 429, 503, 0]) {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (!statusCode) return response('private incomplete response')
        throw new APICallError({
          message: 'private provider detail',
          statusCode,
          url: 'https://example.com',
          requestBodyValues: input,
        })
      },
    })
    try {
      await tailor(input, new AbortController().signal, { model, maxRetries: 0 })
    } catch (e) {
      const failure = interviewFailure(e)
      outcomes.push([failure.stage, model.doGenerateCalls.length, JSON.stringify(failure).includes('private')])
    }
  }
  assert({
    given: 'credentials, throttling, service or response format failures',
    should: 'retry only recoverable failures once and never leak a provider message',
    actual: outcomes,
    expected: [
      ['connection', 1, false],
      ['limit', 1, false],
      ['unavailable', 2, false],
      ['format', 2, false],
    ],
  })
})
