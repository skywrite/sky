import { createOpenAI } from '@ai-sdk/openai'
import { proposed, replyFixture, revised } from '#lib/needsResponse/replyTestHelpers.ts'
import { assert, test } from '#test'
import { createChatRoutes } from './mod.ts'
import { replyThreadTestHost, type ReplyTestCall } from './replyThreadsTestHelpers.ts'

type Fixture = Awaited<ReturnType<typeof replyFixture>>
function start(f: Fixture, options: Parameters<typeof replyThreadTestHost>[1]) {
  const app = createChatRoutes({ ...replyThreadTestHost(f.root, options), replySource: f.service.chatSource })
  f.host.connectChats(app.liveChats)
  return {
    preview: async (id: string) => app.request('/' + id),
    ask: async (id: string, message: string) => {
      const response = await app.request('/' + id + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, saves: true, profile: 'test-thread-model' }),
      })
      const body = await response.text()
      return [response.status, body.includes('event: turn')]
    },
  }
}

test('Chat checks the source again when the first question arrives', async () => {
  const f = await replyFixture()
  try {
    const calls: ReplyTestCall[] = []
    const chat = start(f, { calls })
    const { id, version } = f.first
    const original = await f.service.run(id, version, { action: 'compose' })
    const preview = await chat.preview(original.chatId!)
    const initial = await preview.json()
    const replacement = await f.service.run(id, version, { action: 'compose', answer: 'Ask for details.' })
    const stale = await chat.ask(original.chatId!, 'Why?')
    const current = await f.service.chatSource(replacement.chatId!)
    assert({
      given: 'a new choice that replaced an untouched preview without changing its ID or revision',
      should: 'block the old question and keep delivery details and approval out of the new context',
      actual: [
        preview.headers.get('cache-control'),
        initial.turns,
        initial.replySource.recommendation.reason,
        original.draft!.id === replacement.draft!.id,
        stale,
        current?.draft.text,
        current?.picked,
        current?.recommendation,
        JSON.stringify(current).includes('owner@example.com'),
        calls.length,
        f.sent,
      ],
      expected: [
        'no-store',
        [],
        original.plan!.reason,
        true,
        [409, false],
        revised,
        'Ask for details.',
        undefined,
        false,
        0,
        [],
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('An ordinary chat keeps the source of a short question across restart', async () => {
  const f = await replyFixture()
  try {
    const calls: ReplyTestCall[] = []
    const chat = start(f, { calls })
    const { id, version } = f.first
    const { chatId, draft } = await f.service.run(id, version, { action: 'compose' })
    const first = await chat.ask(chatId!, 'Why?')
    const changed = await f.service.run(id, version, {
      action: 'rewrite',
      draftId: draft!.id,
      revision: draft!.revision,
      instruction: 'Shorten it.',
    })
    const restarted = start(f, { calls })
    const recovered = await (await restarted.preview(chatId!)).json()
    const second = await restarted.ask(chatId!, 'What else?')
    const history = JSON.stringify(calls[1]?.messages)
    assert({
      given: 'a chat about the first version followed by a rewrite and restart',
      should: 'resume the original discussion with its original evidence and no invented transcript messages',
      actual: [
        first,
        second,
        changed.chatId !== chatId,
        recovered.turns.map((turn: { role: string }) => turn.role),
        recovered.turns[0].content,
        calls.some((call) => call.reply),
        history.includes(proposed),
        history.includes(revised),
        history.includes('What else?'),
        f.sent,
      ],
      expected: [[200, true], [200, true], true, ['user', 'assistant'], 'Why?', false, true, false, true, []],
    })
  } finally {
    await f.dispose()
  }
})

test('OpenAI can answer a Needs Response question on retry in the same restored thread', async () => {
  const f = await replyFixture()
  try {
    const { id, version } = f.first
    const { chatId } = await f.service.run(id, version, { action: 'compose' })
    const keys: string[] = []
    const inputs: string[] = []
    const answer = 'The original message does not say what the questions are.'
    const openai = createOpenAI({
      apiKey: 'test-key',
      fetch: (async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        keys.push(body.prompt_cache_key)
        inputs.push(JSON.stringify(body.input))
        // Reproduce an already failed turn, then enforce the endpoint limit on retry.
        if (keys.length === 1 || body.prompt_cache_key?.length > 64)
          return Response.json(
            { error: { message: 'Invalid prompt_cache_key', type: 'invalid_request_error' } },
            { status: 400 },
          )
        const events = [
          { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'answer' } },
          { type: 'response.output_text.delta', item_id: 'answer', delta: answer },
          { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'answer' } },
          { type: 'response.completed', response: {} },
        ]
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as typeof fetch,
    })
    const options = { model: { model: openai('test-model') } }
    await start(f, options).ask(chatId!, 'Why?')
    const restarted = start(f, options)
    const failed = await (await restarted.preview(chatId!)).json()
    await restarted.ask(chatId!, 'Why?')
    const recovered = await (await restarted.preview(chatId!)).json()
    assert({
      given: 'a long reply thread ID and a failed first turn restored from disk',
      should: 'keep the original URL and evidence, with a stable prompt cache key accepted by OpenAI',
      actual: [
        chatId!.length > 64,
        failed.turns.at(-1)?.error?.includes('prompt_cache_key'),
        keys.length,
        Boolean(keys[0] && keys[0].length <= 64 && keys[0] === keys[1]),
        inputs[1]?.includes(proposed),
        recovered.id,
        recovered.turns.at(-1)?.content,
        f.sent,
      ],
      expected: [true, true, 2, true, true, chatId, answer, []],
    })
  } finally {
    await f.dispose()
  }
})
