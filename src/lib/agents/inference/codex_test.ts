import { spyOn } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as commands from '#lib/coding/herdr.ts'
import { assert, test } from '#test'
import { activityPage, activityQuery } from '../broker/activity.ts'
import * as installer from '../terminal/codexInstall.ts'
import { forwardCodex } from './codex.ts'
import { diagnosticHeader, readCodexDiagnostic, type CodexRelayFailure } from './codexDiagnostic.ts'
import { prepareGuestCodex } from './codexGuest.ts'
import { codexSignedIn } from './codexLogin.ts'
import { ledger, recordCodexFailure } from './manager.ts'
import { forward, type Call } from './policy.ts'
import { readFailure } from './rejection.ts'

const model = 'gpt-6.3-astra'
const payload = {
  model,
  stream: true,
  store: false,
  tool_choice: 'auto',
  parallel_tool_calls: false,
  input: [
    {
      type: 'additional_tools',
      role: 'developer',
      tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'check' }] }],
    },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check the build.' }] },
  ],
  reasoning: { effort: 'high', context: 'all_turns' },
}
function call(changes: object = {}, url = 'sky:codex'): Call {
  return {
    id: 1,
    type: 'application/json',
    beta: '',
    url,
    data: Buffer.from(JSON.stringify({ ...payload, ...changes })).toString('base64'),
  }
}

test('Codex verifies the VM connection without a prompt, login token or quota charge', async () => {
  const signal = AbortSignal.timeout(3000)
  const check: Call = { id: 1, url: 'sky:check-codex', data: '', beta: '', type: '' }
  let credentials = 0
  const auth = async () => {
    credentials++
    return undefined
  }
  const probe = await forwardCodex(
    check,
    signal,
    async (provider, model, image, checking) => provider === 'codex' && model === '' && !image && checking === true,
    fetch,
    auth,
  )
  const revoked = await forwardCodex(check, signal, async () => false, fetch, auth)
  const payload = await forwardCodex(call({}, check.url), signal, async () => true, fetch, auth)
  const roots = { DIR_SKY_LOCAL: '/sample/local', DIR_BASE: '/sample/base', DIR_USER_DATA: '/sample/data' }
  const inspect = async (model: string) =>
    prepareGuestCodex('/sample/smolvm', roots, signal, async (_, args = []) => ({
      code: 0,
      stderr: '',
      success: args[1] === '/sample/local/vm' && args[args.indexOf('--user') + 1] === 'sky',
      stdout: JSON.stringify({ model, effort: 'high' }),
    }))
  assert({
    given: 'an authorized guest, a revoked grant, an attempt to attach a prompt and two guest model reports',
    should: 'check the grant for free and display only a known model and effort',
    actual: [
      await probe.json(),
      revoked.status,
      payload.ok,
      credentials,
      await inspect(model),
      await inspect('foreign-model'),
    ],
    expected: [{ ready: true }, 403, false, 0, { state: 'ready', label: 'GPT 6.3 Astra · High' }, { state: 'model' }],
  })
})

test('Codex subscription requests use only the owner-approved route and local tools', async () => {
  let auth = 0
  const signal = AbortSignal.timeout(4000)
  const allow = async () => true
  const refused: number[] = []
  for (const request of [
    call({}, 'https://chatgpt.com/backend-api/codex/responses'),
    call({}, 'sky:check-model'),
    call({ store: true }),
    call({ previous_response_id: 'saved' }),
    call({ model: 'gemini-4-neon' }),
    call({ service_tier: 'fast' }),
    call({ tools: [{ type: 'web_search' }] }),
    call({
      input: [
        {
          type: 'additional_tools',
          tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'mcp', name: 'external' }] }],
        },
      ],
    }),
    call({
      input: [
        ...payload.input,
        { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'https://example.org/' }] },
      ],
    }),
    call({ input: [...payload.input, { type: 'item_reference', id: 'saved' }] }),
    call({ input: [] }),
    { ...call(), beta: 'test' },
  ]) {
    const response = await forwardCodex(request, signal, allow, fetch, async () => {
      auth++
      return undefined
    })
    refused.push(response.status)
  }
  const normal = await forward(call(), signal, allow, fetch, async () => {
    auth++
    return undefined
  })
  assert({
    given: 'account references, arbitrary routes, hosted tools and a call on the general inference socket',
    should: 'deny them before asking for any credential',
    actual: [refused.every((status) => status === 403), normal.status, auth],
    expected: [true, 403, 0],
  })
})

test('Subscription relay retries one 401, discards account metadata and respects the shared daily request cap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-quota-'))
  try {
    const usage = ledger(dir)
    await usage.save({ enabled: false, dailyRequests: 2 })
    const signIns: boolean[] = []
    const failures: CodexRelayFailure[] = []
    const seen: unknown[] = []
    const network = (async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers)
      seen.push([url, headers.get('authorization'), headers.get('chatgpt-account-id'), init.redirect])
      if (seen.length === 1) return new Response('sensitive error', { status: 401 })
      return new Response('data: result\n\n', {
        headers: { 'content-type': 'text/event-stream', 'set-cookie': 'sensitive', 'x-account': 'sensitive' },
      })
    }) as unknown as typeof fetch
    const request = () =>
      forwardCodex(
        call(),
        AbortSignal.timeout(4000),
        usage.reserve,
        network,
        async (refresh) => {
          signIns.push(refresh)
          return { token: refresh ? 'refreshed' : 'initial', account: 'sample' }
        },
        async (report) => {
          failures.push(report)
        },
      )
    const streamed = await request()
    const denied = await request()
    const endpoint = 'https://chatgpt.com/backend-api/codex/responses'
    assert({
      given: 'an enabled Codex channel, disabled API sharing, one expired login and a two-request limit',
      should: 'keep both tokens and provider headers on the Mac and account for the retry',
      actual: [
        seen,
        signIns,
        await streamed.text(),
        Object.fromEntries(streamed.headers),
        denied.status,
        (await usage.counts()).models,
        await usage.reserve('openai', model, false),
        failures,
      ],
      expected: [
        [
          [endpoint, 'Bearer initial', 'sample', 'manual'],
          [endpoint, 'Bearer refreshed', 'sample', 'manual'],
        ],
        [false, true],
        'data: result\n\n',
        { 'content-type': 'text/event-stream' },
        429,
        { ['codex/' + model]: 2 },
        { denied: 'off' },
        [],
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const login = async () => ({ token: 'private-token', account: 'private-account' })
function relay(network: () => Promise<Response>, observe?: (report: CodexRelayFailure) => Promise<void>) {
  return forwardCodex(
    call({ instructions: 'private-input' }),
    AbortSignal.timeout(3000),
    async () => true,
    network as unknown as typeof fetch,
    login,
    observe,
  )
}

const created = JSON.stringify({ type: 'response.created', response: { id: 'resp_sample' } })

test('A Codex response without a media type streams immediately and preserves its original bytes', async () => {
  const encoder = new TextEncoder()
  const opening = ': keep-alive\r\n\r\nevent: response.created\r\ndata: ' + created + '\r\n\r\n'
  const next = 'data: {"type":"response.output_text.delta","delta":"café"}\n\n'
  const first = encoder.encode(opening + next)
  const split = first.indexOf(0xc3) + 1
  let upstream!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      upstream = controller
      for (const byte of first.subarray(0, opening.length - 1)) controller.enqueue(Uint8Array.of(byte))
      controller.enqueue(first.subarray(opening.length - 1, split))
    },
  })
  let reports = 0
  const result = await relay(
    async () => new Response(body, { headers: { 'set-cookie': 'private-cookie', [diagnosticHeader]: 'spoof' } }),
    async () => {
      reports++
    },
  )
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of result.body!) {
    chunks.push(chunk)
    size += chunk.length
    if (result.ok && size === split) {
      upstream.enqueue(first.subarray(split))
      upstream.close()
    }
  }
  assert({
    given: 'a split first event, a partial second event in the same chunk and a still-open response',
    should: 'release the prefix before completion, pass the rest exactly once and strip upstream headers',
    actual: [result.status, Object.fromEntries(result.headers), Buffer.concat(chunks).equals(first), reports],
    expected: [200, { 'content-type': 'text/event-stream' }, true, 0],
  })
})

test('Only a real Codex event can substitute for a missing Content-Type', async () => {
  const frame = 'data: ' + created + '\n\n'
  // Hono's Response defaults to text/plain when an earlier server test has installed it globally.
  const reply = (text: string, init?: ResponseInit) =>
    relay(async () => new Response(Buffer.from(text), { headers: {}, ...init }))
  const invalid = await Promise.all([
    reply('<html>private page</html>\n\n' + frame),
    reply('{"error":"private error"}'),
    reply('data: not-json\n\n' + frame),
    reply('data: {"type":"response.created"}\n\n'),
    reply('event: error\n\n'),
    reply('event: error\n' + frame),
    reply('data: ' + created),
    reply(': ' + 'a'.repeat(80_000) + '\n\n' + frame),
    reply(frame, { headers: { 'content-type': 'text/html' } }),
    reply(frame, { headers: { 'cf-mitigated': 'challenge' } }),
    reply(frame, { status: 429 }),
  ])
  const good = await reply(frame + 'x'.repeat(80_000))
  const issue = await reply(
    JSON.stringify({ error: { code: 'unsupported_value', param: 'reasoning', message: 'private error' } }),
    { status: 400 },
  )
  assert({
    given: 'invalid, oversized or truncated openings, a challenge, a 429 and a large chunk starting with valid data',
    should: 'check only the first event, reject misleading bodies and preserve the HTTP failure',
    actual: [
      invalid.map((r) => r.status),
      good.status,
      (await good.text()).length,
      issue.status,
      readCodexDiagnostic(issue.headers),
      (await issue.text()).includes('private error'),
    ],
    expected: [
      [...Array(10).fill(502), 429],
      200,
      frame.length + 80_000,
      400,
      { kind: 'response', status: 400, format: 'missing', code: 'unsupported_value', field: 'reasoning' },
      false,
    ],
  })
})

test('Cancelling before or after Codex stream recognition closes the upstream body', async () => {
  const stopped = new AbortController()
  const reading = Promise.withResolvers<void>()
  let cancelled = 0
  const source = (text: string) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from(text))
      },
      pull() {
        reading.resolve()
      },
      cancel() {
        cancelled++
      },
    })
  const waiting = (async () => new Response(source(': waiting\n\n'))) as unknown as typeof fetch
  const pending = forwardCodex(call(), stopped.signal, async () => true, waiting, login)
  await reading.promise
  stopped.abort(new Error('Paused'))
  const paused = await pending.catch((error) => error.message)
  const started = await relay(async () => new Response(source('data: ' + created + '\n\n')))
  await started.body?.cancel()
  assert({
    given: 'a pause during a keep-alive and a downstream disconnect after the first event',
    should: 'propagate cancellation in both directions without reporting a provider failure',
    actual: [paused, started.status, cancelled],
    expected: ['Paused', 200, 2],
  })
})

test('Codex Activity retains the actual upstream response behind a relay 502', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-relay-'))
  try {
    const writes: Promise<void>[] = []
    const results: unknown[] = []
    for (const response of [
      new Response('private-body', { status: 502, headers: { 'content-type': 'text/html; private-data' } }),
      new Response(null, { status: 302, headers: { location: 'https://example.org/private-location' } }),
      new Response('private-body', { headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } }),
      new Response(null, { status: 204 }),
    ]) {
      const reply = await relay(
        async () => response,
        (report) => {
          const write = recordCodexFailure(dir, report)
          writes.push(write)
          return write
        },
      )
      results.push([reply.status, readFailure(reply.headers)?.rule, readCodexDiagnostic(reply.headers)])
      await Promise.all(writes)
    }
    const page = (feed: string) => activityPage(dir, 'UTC', activityQuery.parse({ period: 'all', feed }))
    const events = (await page('all')).events
    assert({
      given: 'an upstream 502, a refused redirect, a challenge and an empty response, without a guest report',
      should: 'keep distinct Mac observations in history, show the latest in Highlights and expose no request data',
      actual: [
        results,
        events.length,
        events.every(
          (e) =>
            e.operation === 'codex.relay' &&
            e.evidence === 'observed' &&
            e.actor === 'system' &&
            e.codex?.model === model &&
            e.codex.effort === 'high' &&
            e.codex.elapsedMs >= 0 &&
            e.codex.relayStatus === 502,
        ),
        events.some(
          (e) => e.detail.includes('HTTP 200 (browser challenge)') && e.detail.includes('Sky returned HTTP 502'),
        ),
        (await page('highlights')).events.length,
        JSON.stringify(events).includes('private-'),
      ],
      expected: [
        [
          [502, 'provider', { kind: 'response', status: 502, format: 'html' }],
          [502, 'provider', { kind: 'response', status: 302, format: 'missing', empty: true }],
          [502, 'provider', { kind: 'response', status: 200, format: 'html', challenge: true }],
          [502, 'provider', { kind: 'response', status: 204, format: 'missing', empty: true }],
        ],
        4,
        true,
        true,
        1,
        false,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Codex error extraction is limited to known JSON codes and schema names', async () => {
  const reports: CodexRelayFailure[] = []
  const replies: unknown[] = []
  for (const error of [
    { code: 'unsupported_value', param: 'reasoning.effort', message: 'private-message' },
    { code: 'private-code', param: 'private-param', type: 'invalid_request_error' },
    { code: 'server_error', message: 'private-message'.repeat(1000) },
  ]) {
    const reply = await relay(
      async () =>
        Response.json(
          { error },
          { status: 400, headers: { 'set-cookie': 'private-cookie', [diagnosticHeader]: 'private-header' } },
        ),
      async (report) => {
        reports.push(report)
      },
    )
    replies.push([
      reply.status,
      readCodexDiagnostic(reply.headers),
      JSON.stringify([Object.fromEntries(reply.headers), await reply.text(), reports]).includes('private-'),
    ])
  }
  const json = { kind: 'response', status: 400, format: 'json' }
  assert({
    given: 'a recognized API error, arbitrary values and an oversized body',
    should: 'retain safe fields without forwarding prose, request data or upstream headers',
    actual: replies,
    expected: [
      [400, { ...json, code: 'unsupported_value', field: 'reasoning.effort' }, false],
      [400, { ...json, code: 'invalid_request_error' }, false],
      [400, json, false],
    ],
  })
})

test('Diagnostics cannot strand a handoff or change authentication and network failures', async () => {
  const reports: CodexRelayFailure[] = []
  const observe = async (report: CodexRelayFailure) => {
    reports.push(report)
    throw new Error('Activity unavailable')
  }
  const stalled = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"error":'))
    },
  })
  const busy = await relay(
    async () => new Response(stalled, { status: 503, headers: { 'content-type': 'application/json' } }),
    observe,
  )
  const loginFailed = await relay(
    async () => new Response('private-error', { status: 401, headers: { 'content-type': 'text/plain' } }),
    observe,
  )
  const network = await relay(async () => {
    throw new TypeError('private-host', { cause: { code: 'ENOTFOUND' } })
  }, observe)
  const timedOut = new AbortController()
  const timeout = (async () => {
    timedOut.abort(new DOMException('Expired', 'TimeoutError'))
    throw timedOut.signal.reason
  }) as unknown as typeof fetch
  const deadline = await forwardCodex(call(), timedOut.signal, async () => true, timeout, login, observe)
  const broken = await relay(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('private-body'))
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      ),
    observe,
  )
  const local = await forwardCodex(
    call(),
    AbortSignal.timeout(2000),
    async () => {
      throw new Error('private-path')
    },
    fetch,
    login,
    observe,
  )
  const stopped = new AbortController()
  const cancel = (async () => {
    stopped.abort(new Error('Paused'))
    throw stopped.signal.reason
  }) as unknown as typeof fetch
  const paused = await forwardCodex(call(), stopped.signal, async () => true, cancel, login, observe).catch(
    (e) => e.message,
  )
  assert({
    given: 'a stalled error body, repeated 401, DNS error, local issue, cancellation and unavailable Activity',
    should: 'classify only terminal failures, preserving original rejection rules and the owner pause',
    actual: [
      [busy, loginFailed, network, deadline, broken, local].map((r) => [
        r.status,
        readFailure(r.headers)?.rule,
        readCodexDiagnostic(r.headers),
      ]),
      reports.map((r) => r.refreshed),
      JSON.stringify(reports).includes('private-'),
      paused,
    ],
    expected: [
      [
        [503, 'provider', { kind: 'response', status: 503, format: 'json' }],
        [401, 'disconnected', { kind: 'response', status: 401, format: 'text' }],
        [502, 'unavailable', { kind: 'transport', cause: 'dns' }],
        [502, 'unavailable', { kind: 'deadline' }],
        [429, 'provider', { kind: 'response', status: 429, format: 'json' }],
        [502, 'unavailable', { kind: 'relay' }],
      ],
      [false, true, false, false, false, false],
      false,
      'Paused',
    ],
  })
})

test('Codex rejects missing sign-in, revocation and redirects without leaking provider error details', async () => {
  const signal = AbortSignal.timeout(4000)
  const auth = async () => ({ token: 'synthetic', account: 'sample' })
  let calls = 0
  const network = (async () => {
    calls++
    return new Response('synthetic', { status: 302, headers: { location: 'https://example.org/synthetic' } })
  }) as unknown as typeof fetch
  const missing = await forwardCodex(
    call(),
    signal,
    async () => true,
    network,
    async () => undefined,
  )
  let granted = true
  const revoked = await forwardCodex(
    call(),
    signal,
    async () => granted,
    network,
    async () => {
      granted = false
      return auth()
    },
  )
  const redirect = await forwardCodex(call(), signal, async () => true, network, auth)
  assert({
    given: 'no ChatGPT login, a grant revoked during authentication and a redirect',
    should: 'fail closed and return only a sanitized failure',
    actual: [
      missing.status,
      revoked.status,
      redirect.status,
      redirect.headers.has('location'),
      (await redirect.text()).includes('synthetic'),
      calls,
    ],
    expected: [401, 403, 502, false, false, 1],
  })
})

test('The Mac CLI handles ChatGPT sign-in and token refresh over private pipes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-login-'))
  const binary = join(dir, 'codex')
  const lookup = spyOn(commands, 'installed').mockResolvedValue(binary)
  const cache = spyOn(installer, 'cachedCodex').mockReturnValue(undefined)
  const fixture = (method: string) =>
    writeFile(
      binary,
      `#!/bin/sh
test "$1" = app-server || exit 1
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{}}' ;;
    *'"method":"initialized"'*) ;;
    *'"method":"getAuthStatus"'*)
      case "$line" in
        *'"includeToken":false'*) token=null ;;
        *'"refreshToken":true'*) token='"updated"' ;;
        *) token='"sample"' ;;
      esac
      echo '{"id":2,"result":{"authMethod":"${method}","authToken":'"$token"'}}' ;;
    *'"method":"accountSession/list"'*)
      echo '{"id":3,"result":{"sessions":[{"isActive":false,"selectedWorkspaceAccountId":"unused"},{"isActive":true,"selectedWorkspaceAccountId":"active"}]}}' ;;
    *) exit 1 ;;
  esac
done
`,
      { mode: 0o700 },
    )
  try {
    const signal = AbortSignal.timeout(4000)
    const seen: string[] = []
    const network = (async (_url: string, options: RequestInit) => {
      const headers = new Headers(options.headers)
      seen.push(headers.get('authorization') + '/' + headers.get('chatgpt-account-id'))
      return seen.length === 1
        ? new Response('', { status: 401 })
        : new Response('done', { headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    const send = () => forwardCodex(call(), signal, async () => true, network)
    await fixture('apikey')
    const key = await codexSignedIn(signal)
    const refused = await send()
    await fixture('chatgpt')
    const ready = await codexSignedIn(signal)
    const reply = await send()
    assert({
      given: 'an API key, then a ChatGPT login with two workspaces and an expired session',
      should: 'accept only the active ChatGPT workspace, refresh with the CLI and return no account details',
      actual: [key, refused.status, ready, seen, await reply.text()],
      expected: [false, 401, true, ['Bearer sample/active', 'Bearer updated/active'], 'done'],
    })
  } finally {
    lookup.mockRestore()
    cache.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})
