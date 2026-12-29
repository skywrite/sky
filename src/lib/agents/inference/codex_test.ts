import { spyOn } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as commands from '#lib/coding/herdr.ts'
import { assert, test } from '#test'
import * as installer from '../terminal/codexInstall.ts'
import { forwardCodex } from './codex.ts'
import { prepareGuestCodex } from './codexGuest.ts'
import { codexSignedIn } from './codexLogin.ts'
import { ledger } from './manager.ts'
import { forward, type Call } from './policy.ts'

const model = 'gpt-6.3-astra'
const payload = {
  model,
  stream: true,
  store: false,
  tool_choice: 'auto',
  parallel_tool_calls: true,
  input: [
    {
      type: 'additional_tools',
      tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'check' }] }],
    },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check the build.' }] },
  ],
  reasoning: { effort: 'high' },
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
      forwardCodex(call(), AbortSignal.timeout(4000), usage.reserve, network, async (refresh) => {
        signIns.push(refresh)
        return { token: refresh ? 'refreshed' : 'initial', account: 'sample' }
      })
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
      ],
      expected: [
        [
          [endpoint, 'Bearer initial', 'sample', 'error'],
          [endpoint, 'Bearer refreshed', 'sample', 'error'],
        ],
        [false, true],
        'data: result\n\n',
        { 'content-type': 'text/event-stream' },
        429,
        { ['codex/' + model]: 2 },
        { denied: 'off' },
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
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
