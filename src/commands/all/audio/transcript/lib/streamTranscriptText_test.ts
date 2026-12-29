import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { createGeminiProvider } from '#shared/ai/llm/geminiProvider.ts'
import { assert, test } from '#test'
import { streamTranscriptText } from './streamTranscriptText.ts'

function response(text: string, finishReason?: string, continuationToken?: string): Response {
  const limited = finishReason === 'MAX_TOKENS'
  const event = {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason, continuationToken }],
    usageMetadata: {
      promptTokenCount: 1_000,
      thoughtsTokenCount: limited ? 65_536 : 0,
      candidatesTokenCount: limited ? 0 : 4,
    },
  }
  return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
}

function gemini(...replies: Response[]) {
  const calls: { generationConfig: { maxOutputTokens?: number }; continuationToken?: string }[] = []
  const provider = createGeminiProvider({
    secrets: new TestSecretsProvider({ 'gemini/main': createSecret('test-key') }),
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)))
      const reply = replies.shift()
      if (!reply) throw new Error('Unexpected model request')
      return reply
    }) as typeof fetch,
  })
  return {
    calls,
    model: {
      model: provider('gemini-4-neon'),
      providerOptions: { google: { thinkingConfig: { thinkingLevel: 'xhigh' } } },
      maxRetries: 0,
    },
  }
}

test('a transcript resumes a thought-only or partial response with the original Gemini request', async () => {
  for (const prefix of ['', '{"issues":']) {
    const complete = '{"issues":[]}'
    const { model, calls } = gemini(
      response(prefix, 'MAX_TOKENS', 'sample-continuation'),
      response(complete.slice(prefix.length), 'STOP'),
    )
    const visible: string[] = []
    let continued = 0
    const text = await streamTranscriptText({
      model,
      prompt: 'Check the Atlas transcript.',
      onText: (delta) => visible.push(delta),
      onContinue: () => continued++,
    })
    const first = calls[0]
    assert({
      given: prefix ? 'the beginning of a JSON answer' : 'a whole response budget spent thinking',
      should: 'continue the same prompt and settings and deliver every piece of the finished answer once',
      actual: { text, visible: visible.join(''), continued, calls: calls.slice(1) },
      expected: {
        text: complete,
        visible: complete,
        continued: 1,
        calls: [
          {
            ...first,
            generationConfig: { ...first.generationConfig, maxOutputTokens: 131_072 },
            continuationToken: 'sample-continuation',
          },
        ],
      },
    })
  }
})

test('the continuation fits the available window and stops at its own limit or a configured budget', async () => {
  for (const configured of [true, false]) {
    const { model, calls } = gemini(response('', 'MAX_TOKENS', 'first'), response('unfinished', 'MAX_TOKENS', 'next'))
    const error = await streamTranscriptText({
      model: { ...model, contextWindow: 80_000, ...(configured ? { maxOutputTokens: 65_536 } : {}) },
      prompt: 'Write up the Atlas meeting.',
    }).catch((err: Error) => err.message)
    assert({
      given: configured ? 'a preset with an explicit output limit' : 'a second cutoff near the context limit',
      should: 'respect the available budget and report the reason the step could not finish',
      actual: [calls.map((call) => call.generationConfig.maxOutputTokens), error.includes('output limit')],
      expected: [configured ? [65_536] : [undefined, 79_000], true],
    })
  }
})

test('an empty, interrupted, declined, or unresumable response cannot become a transcript checkpoint', async () => {
  for (const [reply, expected] of [
    [response('   ', 'STOP'), 'without returning text'],
    [response('Partial notes'), 'ended early (interrupted)'],
    [response('', 'SAFETY'), 'declined'],
    [response('Partial notes', 'MAX_TOKENS'), 'output limit'],
  ] as const) {
    const { model, calls } = gemini(reply)
    const error = await streamTranscriptText({ model, prompt: 'Write up the Atlas meeting.' }).catch(
      (err: Error) => err.message,
    )
    assert({
      given: 'a model response without a complete answer',
      should: 'report the stop reason and leave the transcript available for retry',
      actual: [error.includes(expected), calls.length],
      expected: [true, 1],
    })
  }
})

test('a provider error retains its cause when the stream has no completed steps', async () => {
  const failure = { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Access denied' } }
  const { model, calls } = gemini(Response.json(failure, { status: 403 }))
  const result = await streamTranscriptText({ model, prompt: 'Check the Atlas transcript.' }).catch(
    (err: Error) => err.message,
  )
  assert({
    given: 'an error before the model produces any text',
    should: 'report the provider error to the import',
    actual: [result, calls.length],
    expected: ['Access denied', 1],
  })
})

test('cancelling before a continuation keeps the partial text out of the result', async () => {
  const { model, calls } = gemini(response('Partial notes', 'MAX_TOKENS', 'first'))
  const abort = new AbortController()
  const result = await streamTranscriptText({
    model,
    prompt: 'Write up the Atlas meeting.',
    signal: abort.signal,
    onContinue: () => abort.abort(new Error('Cancelled')),
  }).catch((err: Error) => err.message)
  assert({
    given: 'a cancellation at the output limit',
    should: 'stop before sending or checkpointing another response',
    actual: [result, calls.length],
    expected: ['Cancelled', 1],
  })
})
