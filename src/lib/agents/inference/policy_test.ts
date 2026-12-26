import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SUBQ_SAVANT_MODEL, SUBQ_SNAP_MODEL } from '#shared/ai/llm/subqProvider.ts'
import { JEV_MODEL } from '#shared/ai/typesafe/client.ts'
import { assert, test } from '#test'
import { ledger } from './manager.ts'
import { callSchema, forward, type Call } from './policy.ts'

const responses = 'https://api.openai.com/v1/responses'
const messages = 'https://api.anthropic.com/v1/messages'
const model = 'gpt-6.3-astra'
const call = (url: string, body: unknown): Call => ({
  id: 1,
  url,
  type: 'application/json',
  beta: '',
  data: Buffer.from(JSON.stringify(body)).toString('base64'),
})

test('Shared providers use the exact operation and authentication for each SDK', async () => {
  const seen: string[] = []
  const network = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    const auth = headers.get('authorization') || headers.get('x-api-key') || headers.get('x-goog-api-key')
    const body = JSON.parse(String(init.body))
    seen.push([auth, init.redirect, body.store, body.stream].join('/'))
    return new Response('data: done\n\n', {
      headers: { 'content-type': 'text/event-stream', 'x-ratelimit-remaining-requests': '8', 'set-cookie': 'secret' },
    })
  }) as unknown as typeof fetch
  const calls = [
    call(responses, { model, store: true, stream: true, input: 'hello' }),
    call(messages, { model: 'claude-sonnet-5-5', stream: true }),
    call('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse', {
      contents: [],
    }),
    call('https://api.cerebras.ai/v1/chat/completions', { model: 'inkling-2-small' }),
    call('https://api.typesafe.ai/v1/systemone', { model: JEV_MODEL }),
    call('https://api.subq.ai/v1/systemone', { model: SUBQ_SNAP_MODEL }),
    call('https://api.subq.ai/v1/chat/completions', { model: SUBQ_SAVANT_MODEL }),
  ]
  for (const input of calls) {
    const result = await forward(
      input,
      new AbortController().signal,
      async () => true,
      network,
      async (id) => 'mock-' + id,
    )
    assert({
      given: 'a supported provider request',
      should: 'return native streaming and rate headers without cookies',
      actual: [
        result.status,
        await result.text(),
        result.headers.get('x-ratelimit-remaining-requests'),
        result.headers.has('set-cookie'),
      ],
      expected: [200, 'data: done\n\n', '8', false],
    })
  }
  assert({
    given: 'a mixture of model and decision SDKs',
    should: 'sign on the owner, refuse redirects and disable stored responses',
    actual: seen,
    expected: [
      'Bearer mock-openai/error/false/true',
      'mock-anthropic/error//true',
      'mock-gemini/error//',
      'Bearer mock-cerebras/error//',
      'Bearer mock-typesafe/error//',
      'Bearer mock-subq/error//',
      'Bearer mock-subq/error//',
    ],
  })
})

test('OpenRouter shared access excludes alternate routing, hosted tools and private account operations', async () => {
  const route = 'https://openrouter.ai/api/v1/chat/completions'
  const model = 'deepseek/deepseek-v4.1-flash-1214'
  const requests: unknown[] = []
  const network = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)).provider)
    return new Response('{}')
  }) as typeof fetch
  const send = (changes: object, url = route) =>
    forward(
      call(url, { model, messages: [], ...changes }),
      new AbortController().signal,
      async () => ({ maxPrice: 3 }),
      network,
      async () => 'test-only',
    )
  const denied = await Promise.all(
    [
      { provider: {} },
      { model: 'openrouter/auto' },
      { models: [model] },
      { plugins: [{ id: 'web' }] },
      { preset: 'saved' },
      { tools: [{ type: 'web_search' }] },
    ].map((item) => send(item)),
  )
  assert({
    given: 'untrusted guest requests and the owner’s token price ceiling',
    should: 'charge only approved inline completions with the host limit',
    actual: [
      (await send({})).status,
      (await send({}, 'https://openrouter.ai/api/v1/key')).status,
      denied.every((r) => r.status === 403),
      requests,
    ],
    expected: [200, 403, true, [{ max_price: { prompt: 3, completion: 3, request: 0, image: 0 } }]],
  })
})

test('An agent still on the previous Sky keeps its models while its machine catches up', async () => {
  const models = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-4-8']
  const statuses = await Promise.all(
    models.map(async (name) => {
      const network = (async () => new Response('{}')) as unknown as typeof fetch
      const input = call(messages, { model: name })
      return (
        await forward(
          input,
          new AbortController().signal,
          async () => true,
          network,
          async () => 'mock',
        )
      ).ok
    }),
  )
  assert({
    given: 'the shipped Claude models, the two they just replaced and one Sky no longer uses',
    should: 'forward the current and replaced models, and refuse the other',
    actual: statuses,
    expected: [true, true, true, true, false],
  })
})

test('No arbitrary forwarding or retrieval of owner account resources', async () => {
  let secrets = 0
  const examples = [
    call('http://127.0.0.1/health', { model }),
    call(responses + '?key=abc', { model }),
    call(responses + '/private', { model }),
    call('https://api.openai.com/v1/files', { model }),
    call('https://api.openai.com/v1/realtime/client_secrets', { model }),
    call(responses, { model: 'unknown' }),
    call(responses, { model, previous_response_id: 'response' }),
    call(responses, { model, conversation: 'id' }),
    call(responses, { model, tools: [{ type: 'file_search' }] }),
    call(responses, { model, input: [{ type: 'item_reference', id: 'item' }] }),
    call(responses, { model, input: [{ type: 'input_image', file_id: 'file' }] }),
    call(messages, { model: 'claude-sonnet-5-5', mcp_servers: [{ url: 'https://example.org' }] }),
    call(messages, { model: 'claude-sonnet-5-5', thread: { type: 'create' } }),
    call(messages, { model: 'claude-sonnet-5-5', thread: { type: 'continue', previous_message_id: 'msg_test' } }),
    call('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent', {
      cachedContent: 'cachedContents/atlas',
    }),
    call('https://api.openai.com/v1/images/generations', { model: 'gpt-image-2.6-flare', prompt: 'tile', n: 8 }),
  ]
  for (const input of examples) {
    const response = await forward(
      input,
      new AbortController().signal,
      async () => false,
      fetch,
      async () => {
        secrets++
        return undefined
      },
    )
    assert({
      given: 'an unauthorized operation or account reference',
      should: 'deny before even reading a key',
      actual: [response.status, secrets],
      expected: [403, 0],
    })
  }
  const denied = await forward(
    call(responses, { model }),
    new AbortController().signal,
    async () => true,
    (async () => new Response('leaked credential', { status: 401 })) as unknown as typeof fetch,
    async () => 'mock',
  )
  assert({
    given: 'a hostile frame and a provider authentication error',
    should: 'refuse extra fields and never relay the raw error',
    actual: [
      callSchema.safeParse({ ...examples[0], headers: {} }).success,
      denied.status,
      (await denied.text()).includes('leaked'),
    ],
    expected: [false, 401, false],
  })
})

test('Model use is reserved atomically, unlimited by default, ignores token checks, and enforces optional limits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-ledger-'))
  try {
    let day = '2026-01-03'
    const settings = { enabled: true, dailyImages: 1, dailyRequests: 2 }
    const account = ledger(dir, () => day)
    const image = () => account.reserve('openai', 'illustration', true)
    const chat = () => account.reserve('anthropic', 'writer', false)
    const tokens = () => account.reserve('anthropic', 'writer', false, true)
    const off = await chat()
    await account.save(settings)
    const tokenOk = await tokens()
    const simultaneous = await Promise.all([image(), image()])
    const allowed = await chat()
    const exhausted = await chat()
    const atCapacity = await account.reserve('anthropic', '', false, 'probe')
    const tokenWhileCapped = await tokens()
    const next = ledger(dir, () => day)
    const saved = await next.counts()
    day = '2026-01-04'
    const reset = await next.reserve('anthropic', '', false, 'probe')
    assert({
      given: 'a recovery probe at the daily limit and another after reset',
      should: 'enforce the host limit without charging for the probe',
      actual: [atCapacity, reset, (await next.counts()).requests],
      expected: [{ denied: 'daily-requests', limit: 2 }, true, 0],
    })
    const fresh = await image()
    // Clearing optional limits restores unlimited access.
    await next.save({ enabled: true })
    const unlimitedCalls = await Promise.all([chat(), chat(), image(), image()])
    await next.save({ enabled: false })
    const revoked = await chat()
    const cappedRes = await forward(
      {
        id: 1,
        url: 'https://api.anthropic.com/v1/messages',
        type: 'application/json',
        beta: '',
        data: Buffer.from(JSON.stringify({ model: 'claude-opus-5-6', messages: [] })).toString('base64'),
      },
      new AbortController().signal,
      async () => ({ denied: 'daily-requests', limit: 2 }),
      (async () => new Response('ok')) as unknown as typeof fetch,
      async () => 'mock',
    )
    const cappedBody = (await cappedRes.json()) as { error?: { message?: string } }
    assert({
      given: 'a new guest, free token checks, racing images, optional limits, unlimited mode and revocation',
      should:
        'grant unlimited use when uncapped, ignore token checks, enforce optional limits with 429, and deny when off',
      actual: [
        off,
        tokenOk,
        simultaneous.filter((r) => r === true).length,
        allowed,
        exhausted,
        tokenWhileCapped,
        saved.requests,
        saved.images,
        fresh,
        unlimitedCalls.every((r) => r === true),
        revoked,
        cappedRes.status,
        cappedBody.error?.message?.includes('Daily request limit reached (2)'),
      ],
      expected: [
        { denied: 'off' },
        true,
        1,
        true,
        { denied: 'daily-requests', limit: 2 },
        true,
        2,
        1,
        true,
        true,
        { denied: 'off' },
        429,
        true,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Shared models distinguish local tool data from provider operations at the same depth', async () => {
  const address = 'https://example.org/catalog'
  const input = { url: address, attachments: [{ file_id: 'inline' }], tools: ['sample'], nested: { container: {} } }
  const history = { type: 'tool_use', name: 'read_public_page', id: 'toolu_sample', input }
  const body = (content: unknown[], role = 'assistant') => ({
    model: 'claude-opus-5-6',
    tools: [
      { name: 'read_public_page', input_schema: { type: 'object', properties: { attachments: { type: 'array' } } } },
    ],
    messages: [{ role, content }],
  })
  let charged = 0
  const submit = (request: Call) =>
    forward(
      request,
      new AbortController().signal,
      async () => {
        charged++
        return true
      },
      (async (_url, options) => new Response(String(options?.body))) as typeof fetch,
      async () => 'mock',
    )
  const ok = await submit(call(messages, body([history])))
  const gemini = await submit(
    call('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent', {
      contents: [
        { role: 'model', parts: [{ functionCall: { name: 'lookup', args: input } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'lookup', response: input } }] },
      ],
    }),
  )
  const image = { type: 'image', source: { type: 'url', url: address } }
  const denied = await submit(call(messages, body([history, image])))
  const diagnostic = (await denied.json()) as { error: { field: string; rule: string; retryable: boolean } }
  const fake = await submit(call(messages, body([history], 'user')))
  const extra = await submit(call(messages, body([{ ...history, source: image.source }])))
  const hosted = await submit(call(messages, body([{ ...history, type: 'server_tool_use' }])))
  const secret = await submit(call(messages, body([{ 'private-key-name': { url: address } }])))
  assert({
    given: 'a complete inline tool call, lookalikes and a URL in a sibling image reference',
    should: 'pass local data, deny resource access before charging, and disclose only the schema location',
    actual: [
      ok.status,
      (await ok.text()).includes(JSON.stringify(input)),
      gemini.status,
      charged,
      denied.status,
      diagnostic.error.rule,
      diagnostic.error.field,
      diagnostic.error.retryable,
      JSON.stringify(diagnostic).includes(address),
      fake.status,
      extra.status,
      hosted.status,
      (await secret.text()).includes('private-key-name'),
    ],
    expected: [
      200,
      true,
      200,
      2,
      403,
      'external_reference',
      'messages[0].content[1].source.url',
      false,
      false,
      403,
      403,
      403,
      false,
    ],
  })
})
