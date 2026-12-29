import * as path from 'node:path'
import { createOpenAI } from '@ai-sdk/openai'
import { replyBackground } from '#lib/needsResponse/replyChat.ts'
import { proposed, replyFixture, revised } from '#lib/needsResponse/replyTestHelpers.ts'
import { listChatAutosaves, writeChatAutosave } from '#shared/models/Chat/ChatStore/autosave.ts'
import { loadResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import { assert, test } from '#test'
import { createChatRoutes } from './mod.ts'
import { replyThreadTestHost, type ReplyTestCall } from './replyThreadsTestHelpers.ts'
import { restoredReplySource } from './responseSource.ts'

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
    const original = await (await chat.preview(chatId!)).json()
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
      given: 'the reply changed after the question was asked',
      should: 'show the same original conversation, recommendation and draft after a restart',
      actual: recovered.replySource,
      expected: original.replySource,
    })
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
        history.split(proposed).length - 1,
        history.includes(revised),
        history.includes('What else?'),
        f.sent,
      ],
      expected: [[200, true], [200, true], true, ['user', 'assistant'], 'Why?', false, 1, false, true, []],
    })
  } finally {
    await f.dispose()
  }
})

async function dismissedChat(f: Fixture, answer?: string) {
  const { id, version } = f.first
  const { chatId } = await f.service.run(id, version, { action: 'compose', answer })
  const chat = start(f, {})
  await chat.ask(chatId!, 'Why?')
  const { replySource } = await (await chat.preview(chatId!)).json()
  await f.host.dismiss(id, version)
  const [snapshot] = await listChatAutosaves(path.join(f.root, 'state'))
  const saved = await loadResumeSession(snapshot!.path, { snapshot: true })
  return { chatId: chatId!, replySource, snapshot: snapshot!, saved }
}

test('A dismissed request keeps its read-only card in the chat snapshot', async () => {
  const f = await replyFixture()
  try {
    const { chatId, replySource, saved } = await dismissedChat(f, 'Ask for details.')
    const restored = await (await start(f, {}).preview(chatId)).json()
    assert({
      given: 'the original request was dismissed before the service restarted',
      should: 'keep the chosen answer with the thread without reopening the request or sending anything',
      actual: [await f.service.chatSource(chatId), saved.recovery?.host?.replySource, restored.replySource, f.sent],
      expected: [undefined, replySource, replySource, []],
    })
  } finally {
    await f.dispose()
  }
})

test('Older reply chats recover the original card from their first model input', async () => {
  const f = await replyFixture()
  try {
    const { chatId, replySource, saved, snapshot } = await dismissedChat(f)
    await writeChatAutosave(snapshot.path, {
      turns: saved.state.conversation,
      startTime: snapshot.startTime,
      resume: null,
      contextLog: saved.state.contextLog,
      recovery: { version: 1, modelMessages: saved.state.modelMessages },
    })
    const calls: ReplyTestCall[] = []
    const restarted = start(f, { calls })
    const restored = await (await restarted.preview(chatId)).json()
    await restarted.ask(chatId, 'What else?')
    const upgraded = await loadResumeSession(snapshot.path, { snapshot: true })
    assert({
      given: 'an older chat that only recorded the card in model history',
      should: 'recover the original card once, keeping the owner’s words separate, and persist it on the next turn',
      actual: [
        restored.replySource,
        restored.turns[0].content,
        JSON.stringify(calls[0]?.messages).split(proposed).length - 1,
        upgraded.recovery?.host?.replySource,
      ],
      expected: [replySource, 'Why?', 1, replySource],
    })
  } finally {
    await f.dispose()
  }
})

test('Recovery only exposes the original read-only reply fields', async () => {
  const f = await replyFixture()
  try {
    const { chatId, saved, replySource } = await dismissedChat(f)
    const host = saved.recovery!.host!
    host.replySource = { ...replySource, target: f.first.target, draft: { ...replySource.draft, id: 'unrelated' } }
    const card = restoredReplySource(saved, chatId)
    host.replySource = { draft: 'invalid' }
    const otherChat = restoredReplySource(saved, 'unrelated-chat')
    saved.state.modelMessages = [
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'Reply' },
      { role: 'user', content: replyBackground(replySource) },
    ]
    assert({
      given: 'extra delivery fields, a malformed card, an unrelated chat or a later quote of the instructions',
      should: 'return only a validated card from the original exchange',
      actual: [card, otherChat, restoredReplySource(saved, chatId)],
      expected: [replySource, undefined, undefined],
    })
  } finally {
    await f.dispose()
  }
})

test('A restart while answering the first question keeps even a multi-block source for retry', async () => {
  const f = await replyFixture()
  try {
    f.first.context!.prior = 'Earlier exchange. '.repeat(1500)
    await f.seed(f.first)
    const { chatId, replySource, saved, snapshot } = await dismissedChat(f)
    const background = replyBackground(replySource)
    await writeChatAutosave(snapshot.path, {
      turns: saved.state.conversation.slice(0, 1),
      startTime: snapshot.startTime,
      resume: null,
      contextLog: [],
      recovery: {
        version: 1,
        modelMessages: [
          { role: 'user', content: background.slice(0, 20_000) },
          {
            role: 'user',
            content: [
              { type: 'text', text: background.slice(20_000) },
              { type: 'text', text: 'Why?' },
            ],
          },
        ],
      },
    })
    const calls: ReplyTestCall[] = []
    const restarted = start(f, { calls })
    const restored = await (await restarted.preview(chatId)).json()
    await restarted.ask(chatId, 'New question')
    const history = JSON.stringify(calls[0]?.messages)
    assert({
      given: 'the last source block shared a model message with an interrupted first question',
      should: 'restore the whole card and give the next question exactly one copy of the source',
      actual: [
        restored.replySource?.conversation.prior === f.first.context!.prior,
        restored.interrupted.message,
        restored.turns,
        history.split('The owner opened this chat from Needs Response').length - 1,
        history.includes(proposed),
        history.includes('Why?'),
        history.includes('New question'),
      ],
      expected: [true, 'Why?', [], 1, true, false, true],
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
