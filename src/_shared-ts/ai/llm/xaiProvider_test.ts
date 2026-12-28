import { generateText } from 'ai'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { envKeyOf, findKey, hasKey } from '../keychainAuthFetch.ts'
import { createXaiProvider, MISSING_XAI_KEY, XAI_RESPONSES, XAI_SECRET } from './xaiProvider.ts'

test('xAI provider signs Responses requests from the keychain and forwards xai provider options', async () => {
  const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = []
  const network = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push({
      url: request.url,
      auth: request.headers.get('authorization'),
      body: (await request.json()) as Record<string, unknown>,
    })
    return Response.json({
      id: 'resp_sample',
      object: 'response',
      created_at: 0,
      model: 'grok-4.7',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_sample',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'OK' }],
        },
      ],
      usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
    })
  }) as typeof fetch

  const provider = createXaiProvider({
    secrets: new TestSecretsProvider({ 'xai/main': createSecret('xai-atlas-test-key') }),
    fetch: network,
  })
  const result = await generateText({
    model: provider('grok-4.7'),
    prompt: 'Reply with OK.',
    providerOptions: { xai: { reasoningEffort: 'low', store: false } },
    maxRetries: 0,
  })

  assert({
    given: 'a keychain xAI key and a Grok 4.7 Responses call with provider options',
    should: 'POST to api.x.ai/v1/responses with Bearer auth, reasoning effort, and store: false',
    actual: [
      calls.length,
      calls[0]?.url,
      calls[0]?.auth,
      calls[0]?.body.model,
      calls[0]?.body.reasoning,
      calls[0]?.body.store,
      result.text,
    ],
    expected: [1, XAI_RESPONSES, 'Bearer xai-atlas-test-key', 'grok-4.7', { effort: 'low' }, false, 'OK'],
  })
})

test('xAI secret prefers keychain, then XAI_API_KEY, then legacy X_AI_KEY', async () => {
  const empty = new TestSecretsProvider()
  const onlyLegacy = (name: string) => (name === 'X_AI_KEY' ? 'xai-legacy-key' : undefined)
  const both = (name: string) =>
    name === 'XAI_API_KEY' ? 'xai-standard-key' : name === 'X_AI_KEY' ? 'xai-legacy-key' : undefined

  assert({
    given: 'X_AI_KEY alone, both XAI_API_KEY and X_AI_KEY, and a keychain entry beside both',
    should: 'resolve legacy fallback when standard is absent, prefer XAI_API_KEY over X_AI_KEY, and let keychain win',
    actual: [
      envKeyOf(XAI_SECRET, onlyLegacy),
      await findKey(empty, XAI_SECRET, onlyLegacy),
      await hasKey(empty, XAI_SECRET, onlyLegacy),
      envKeyOf(XAI_SECRET, both),
      await findKey(empty, XAI_SECRET, both),
      await findKey(new TestSecretsProvider({ 'xai/main': createSecret('xai-keychain-key') }), XAI_SECRET, both),
    ],
    expected: [
      { name: 'X_AI_KEY', key: 'xai-legacy-key' },
      { key: 'xai-legacy-key', source: 'env' },
      true,
      { name: 'XAI_API_KEY', key: 'xai-standard-key' },
      { key: 'xai-standard-key', source: 'env' },
      { key: 'xai-keychain-key', source: 'keychain' },
    ],
  })
})

test('missing xAI key fails with setup instructions recognized by chat error recovery', async () => {
  const prevXai = process.env.XAI_API_KEY
  const prevLegacy = process.env.X_AI_KEY
  delete process.env.XAI_API_KEY
  delete process.env.X_AI_KEY
  try {
    let calls = 0
    const provider = createXaiProvider({
      secrets: new TestSecretsProvider(),
      fetch: (async (_input: RequestInfo | URL) => {
        calls++
        return new Response('{}')
      }) as typeof fetch,
    })
    let message = ''
    try {
      await generateText({ model: provider('grok-4.7'), prompt: 'Say hello.', maxRetries: 0 })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    assert({
      given: 'no xAI key in the keychain or environment',
      should: 'fail with MISSING_XAI_KEY before making a network request',
      actual: [calls, message, message.toLowerCase().includes('no xai api key')],
      expected: [0, MISSING_XAI_KEY, true],
    })
  } finally {
    if (prevXai === undefined) delete process.env.XAI_API_KEY
    else process.env.XAI_API_KEY = prevXai
    if (prevLegacy === undefined) delete process.env.X_AI_KEY
    else process.env.X_AI_KEY = prevLegacy
  }
})
