import { assert, test } from '#test'
import { forgetWarmCache, withAnthropicKeepWarm, withGeminiKeepWarm, withWarmCache } from './keepWarm.ts'

const URL_MESSAGES = 'https://api.anthropic.com/v1/messages'
const CACHED = {
  model: 'claude-opus-5-5',
  max_tokens: 16000,
  stream: true,
  thinking: { type: 'adaptive' },
  system: [{ type: 'text', text: 'Standing rules for the Atlas chat.', cache_control: { type: 'ephemeral' } }],
  messages: [{ role: 'user', content: 'What is on the Atlas roadmap?' }],
}

/** A clock and a timer queue the test moves by hand. */
function harness(wrap: typeof withAnthropicKeepWarm = withAnthropicKeepWarm, keyHeader = 'x-api-key') {
  let time = 0
  const timers: Array<{ at: number; fn: () => void; cancelled: boolean }> = []
  const sent: Array<{ url: string; body: Record<string, unknown>; key: string | null }> = []
  const refreshes: Array<{ model: string; source: string; cacheRead: number }> = []
  let answer = () => Response.json({ usage: { input_tokens: 3, cache_read_input_tokens: 9000, output_tokens: 0 } })
  const fetcher = wrap(
    (async (url, init) => {
      sent.push({
        url: String(url),
        body: JSON.parse(init!.body as string),
        key: new Headers(init?.headers).get(keyHeader),
      })
      return answer()
    }) as typeof fetch,
    {
      now: () => time,
      schedule: (fn, ms) => {
        const timer = { at: time + ms, fn, cancelled: false }
        timers.push(timer)
        return () => (timer.cancelled = true)
      },
      source: () => 'ai:chat',
      onRefresh: ({ model, source, usage }) => refreshes.push({ model, source, cacheRead: usage.cacheRead }),
    },
  )
  /** Move the clock, firing every timer that comes due on the way. */
  const advance = async (ms: number) => {
    const end = time + ms
    for (;;) {
      const next = timers.filter((t) => !t.cancelled && t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      next.cancelled = true
      time = next.at
      next.fn()
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    time = end
  }
  const chat = (key: string | undefined, body: unknown = CACHED, url = URL_MESSAGES) =>
    withWarmCache(key, () =>
      fetcher(url, { method: 'POST', headers: { [keyHeader]: 'test-key' }, body: JSON.stringify(body) }),
    )
  return { sent, refreshes, advance, chat, setAnswer: (fn: () => Response) => (answer = fn) }
}

test('an idle chat’s Claude cache is refreshed before it lapses, for 30 minutes after its last request', async () => {
  const h = harness()
  await h.chat('chat-a')
  await h.advance(269_000)
  const beforeDue = h.sent.length
  await h.advance(1_000)
  const first = h.sent[1]
  await h.advance(29 * 60_000 + 30_000)
  const total = h.sent.length
  await h.advance(10 * 60_000)
  const { stream: _stream, ...cached } = CACHED
  assert({
    given: 'a chat request with a cached prompt, then half an hour of silence',
    should:
      'send the same request with no reply and no stream after 4½ minutes, signed the same, then every 4½ minutes until 30 minutes have passed, and log each refresh',
    actual: {
      beforeDue,
      first: first && { body: first.body, key: first.key },
      refreshes: total - 1,
      afterThirtyMinutes: h.sent.length - total,
      logged: [h.refreshes.length, h.refreshes[0]],
    },
    expected: {
      beforeDue: 1,
      first: { body: { ...cached, max_tokens: 0 }, key: 'test-key' },
      refreshes: 6,
      afterThirtyMinutes: 0,
      logged: [6, { model: 'claude-opus-5-5', source: 'ai:chat', cacheRead: 9000 }],
    },
  })
})

test('a chat’s next request replaces the kept one, and an ended chat is kept no longer', async () => {
  const h = harness()
  await h.chat('chat-b')
  await h.advance(200_000)
  const second = { ...CACHED, messages: [...CACHED.messages, { role: 'user', content: 'And then?' }] }
  await h.chat('chat-b', second)
  await h.advance(100_000)
  const notYet = h.sent.length
  await h.advance(170_000)
  const refreshed = h.sent.at(-1)!.body.messages
  forgetWarmCache('chat-b')
  await h.advance(20 * 60_000)
  assert({
    given: 'a second request 200 seconds after the first, then the chat ending after the first refresh',
    should: 'count 4½ minutes from the second request, refresh it rather than the first, then send nothing more',
    actual: { notYet, refreshed, total: h.sent.length },
    expected: { notYet: 2, refreshed: second.messages, total: 3 },
  })
})

test('nothing is kept outside a chat, for a request Claude would refuse without a reply, or with nothing cached', async () => {
  const h = harness()
  const { system: _system, ...uncached } = CACHED
  await h.chat(undefined)
  await h.chat('chat-c', { ...CACHED, thinking: { type: 'enabled', budget_tokens: 2000 } })
  await h.chat('chat-d', { ...CACHED, tool_choice: { type: 'any' } })
  await h.chat('chat-e', { ...CACHED, output_config: { format: { type: 'json_schema' } } })
  await h.chat('chat-f', uncached)
  await h.chat('chat-g', CACHED, `${URL_MESSAGES}/count_tokens`)
  await h.advance(60 * 60_000)
  assert({
    given:
      'a request outside any chat, one with a thinking budget, a forced tool, a structured output, no cache marker, and a token count',
    should: 'send each once and never refresh any of them',
    actual: h.sent.length,
    expected: 6,
  })
})

test('a refresh that fails is not tried again, and two chats are kept apart', async () => {
  const h = harness()
  await h.chat('chat-h')
  await h.chat('chat-i', { ...CACHED, model: 'claude-fable-5-2' })
  h.setAnswer(() => Response.json({ error: { type: 'overloaded_error' } }, { status: 529 }))
  await h.advance(270_000)
  const afterFailure = h.sent.length
  h.setAnswer(() => Response.json({ usage: { cache_read_input_tokens: 9000 } }))
  await h.advance(20 * 60_000)
  assert({
    given: 'two chats whose first refreshes both fail',
    should: 'send one refresh for each and then stop both',
    actual: {
      afterFailure,
      total: h.sent.length,
      models: h.sent
        .slice(2)
        .map((s) => s.body.model)
        .sort(),
    },
    expected: { afterFailure: 4, total: 4, models: ['claude-fable-5-2', 'claude-opus-5-5'] },
  })
})

test('one refresh that misses the cache does not stop the refreshing, two in a row do', async () => {
  const once = harness()
  await once.chat('chat-j')
  let call = 0
  once.setAnswer(() =>
    ++call === 1
      ? Response.json({ usage: { input_tokens: 3, cache_creation_input_tokens: 9000 } })
      : Response.json({ usage: { input_tokens: 3, cache_read_input_tokens: 9000 } }),
  )
  await once.advance(30 * 60_000)
  const twice = harness()
  await twice.chat('chat-o')
  twice.setAnswer(() => Response.json({ usage: { input_tokens: 3, cache_creation_input_tokens: 9000 } }))
  await twice.advance(30 * 60_000)
  assert({
    given: 'a chat whose first refresh finds the cache gone and writes it again, and one whose refreshes always do',
    should: 'keep refreshing the first for its 30 minutes, and stop the second after two refreshes',
    actual: [once.sent.length - 1, twice.sent.length - 1],
    expected: [6, 2],
  })
})

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse'
const GEMINI_BODY = {
  generationConfig: { maxOutputTokens: 65536, thinkingConfig: { thinkingLevel: 'high' } },
  contents: [{ role: 'user', parts: [{ text: 'What is on the Atlas roadmap?' }] }],
  systemInstruction: { parts: [{ text: `Atlas notes. ${'The rollout is on schedule. '.repeat(8000)}` }] },
}
const geminiAnswer = (cached: number) => () =>
  Response.json({ usageMetadata: { promptTokenCount: 52000, cachedContentTokenCount: cached, thoughtsTokenCount: 1 } })

test('an idle chat’s Gemini cache is refreshed every minute with its own settings, for 15 minutes', async () => {
  const h = harness(withGeminiKeepWarm, 'x-goog-api-key')
  h.setAnswer(geminiAnswer(49950))
  await h.chat('chat-k', GEMINI_BODY, GEMINI_URL)
  await h.advance(59_000)
  const beforeDue = h.sent.length
  await h.advance(1_000)
  const first = h.sent[1]
  await h.advance(15 * 60_000)
  assert({
    given: 'a large Gemini chat request, then a quarter of an hour of silence',
    should:
      'refresh through the plain endpoint after a minute with the same request and one output token, signed the same, every minute for 15 minutes, logging each',
    actual: {
      beforeDue,
      first: first && {
        url: first.url,
        key: first.key,
        body: first.body,
      },
      refreshes: h.sent.length - 1,
      logged: [h.refreshes.length, h.refreshes[0]],
    },
    expected: {
      beforeDue: 1,
      first: {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent',
        key: 'test-key',
        body: { ...GEMINI_BODY, generationConfig: { ...GEMINI_BODY.generationConfig, maxOutputTokens: 1 } },
      },
      refreshes: 14,
      logged: [14, { model: 'gemini-4-neon', source: 'ai:chat', cacheRead: 49950 }],
    },
  })
})

test('a small Gemini chat is not kept, and refreshes that keep missing the cache stop', async () => {
  const small = harness(withGeminiKeepWarm, 'x-goog-api-key')
  await small.chat('chat-l', { ...GEMINI_BODY, systemInstruction: { parts: [{ text: 'Short rules.' }] } }, GEMINI_URL)
  await small.chat('chat-m', GEMINI_BODY, GEMINI_URL.replace(':streamGenerateContent?alt=sse', ':countTokens'))
  await small.advance(15 * 60_000)
  const missed = harness(withGeminiKeepWarm, 'x-goog-api-key')
  missed.setAnswer(geminiAnswer(0))
  await missed.chat('chat-n', GEMINI_BODY, GEMINI_URL)
  await missed.advance(15 * 60_000)
  assert({
    given: 'a small chat, a token count, and a large chat whose refreshes read nothing from the cache',
    should: 'refresh neither of the first two, and stop the large chat after two refreshes',
    actual: [small.sent.length, missed.sent.length],
    expected: [2, 3],
  })
})
