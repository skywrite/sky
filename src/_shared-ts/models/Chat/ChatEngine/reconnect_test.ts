import { spyOn } from 'bun:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogle } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModelV4StreamPart, LanguageModelV4StreamResult } from '@ai-sdk/provider'
import { APICallError, jsonSchema } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { NoAnswerError, withStreamIdleGuard } from '#shared/ai/llm/idleGuardFetch.ts'
import { assert, test } from '#test'
import ChatEngine, { type ApprovalHandler, type ChatEngineEvent, TurnError } from './mod.ts'

const error = (message: string, isRetryable = true, statusCode?: number) =>
  new APICallError({ message, url: 'https://example.com/model', requestBodyValues: {}, isRetryable, statusCode })
const lost = error('The socket connection was closed unexpectedly.')
const text = (delta: string): LanguageModelV4StreamPart[] => [
  { type: 'text-start', id: 'text' },
  { type: 'text-delta', id: 'text', delta },
]
const call = (toolCallId: string, toolName = 'save'): LanguageModelV4StreamPart[] => [
  { type: 'tool-call', toolCallId, toolName, input: '{}' },
]
const finish = (unified: 'stop' | 'tool-calls' | 'interrupted', input = 1): LanguageModelV4StreamPart => ({
  type: 'finish',
  finishReason: { unified, raw: undefined },
  usage: {
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
})
/** One answer of the model. An error at the end breaks the connection there. */
const step = (parts: LanguageModelV4StreamPart[], broken?: Error): LanguageModelV4StreamResult => ({
  stream: new ReadableStream({
    async start(stream) {
      stream.enqueue({ type: 'stream-start', warnings: [] })
      for (const part of parts) stream.enqueue(part)
      await new Promise((resolve) => setTimeout(resolve, 1))
      if (broken) stream.error(broken)
      else stream.close()
    },
  }),
})
const saving = (id: string, input?: number) => step([...text('Saving. '), ...call(id), finish('tool-calls', input)])
const saved = () => step([...text('It is saved.'), finish('stop')])

/** The SDK itself asks twice more for an answer that never started, after 2 and 4 seconds. */
async function withoutWaiting<T>(run: () => Promise<T>): Promise<T> {
  const timer = globalThis.setTimeout
  const quick = spyOn(globalThis, 'setTimeout').mockImplementation(((action: () => void, ms?: number) =>
    timer(action, Math.min(ms ?? 0, 1))) as typeof setTimeout)
  try {
    return await run()
  } finally {
    quick.mockRestore()
  }
}

/** What someone who follows the events has on screen. */
const shown = (events: ChatEngineEvent[]) =>
  events.reduce(
    (reply, event) =>
      event.type === 'text-delta' ? reply + event.text : event.type === 'text-reset' ? event.text : reply,
    '',
  )

/** The tools that still look busy when the answer breaks off. */
const leftOpen = (events: ChatEngineEvent[]) => {
  const open = new Set<string>()
  return events.flatMap((event) => {
    if (event.type === 'tool-execution-start') open.add(event.toolCallId)
    if (event.type === 'tool-execution-end') open.delete(event.toolCallId)
    return event.type === 'retrying' ? [...open] : []
  })
}

async function turn(
  answers: (() => LanguageModelV4StreamResult)[],
  settings: {
    maxRetries?: number
    maxSteps?: number
    approve?: ApprovalHandler
    save?: () => unknown
    /** Really wait, and press Stop right away. */
    stop?: boolean
  } = {},
) {
  const events: ChatEngineEvent[] = []
  const waits: number[] = []
  const stop = new AbortController()
  let saves = 0
  let asked = 0
  const model = new MockLanguageModelV4({ doStream: async () => (answers[asked++] ?? answers.at(-1)!)() })
  const engine = new ChatEngine({
    model: { model, maxRetries: settings.maxRetries },
    maxSteps: settings.maxSteps,
    approvalHandler: settings.approve ?? (async () => ({ approved: false, reason: 'Unused.' })),
    onEvent: (event) => {
      events.push(event)
      if (settings.stop && event.type === 'retrying') setTimeout(() => stop.abort(), 1)
    },
    retryWait: settings.stop ? undefined : async (ms) => void waits.push(ms),
  })
  engine.appendUserMessage('Save the example.')
  const execute = async () => {
    saves++
    return settings.save ? settings.save() : { saved: saves }
  }
  const tool = { inputSchema: jsonSchema({ type: 'object', properties: {} }), execute }
  const outcome = await engine
    .runTurn({
      instructions: ['Test assistant.'],
      abortSignal: stop.signal,
      tools: { save: tool, send: tool },
      toolApproval: settings.approve ? { send: 'user-approval' } : {},
    })
    .catch((problem: TurnError) => problem)
  const prompts = model.doStreamCalls.map((request) => JSON.stringify(request.prompt))
  return { outcome, events, waits, prompts, saves, history: JSON.stringify(engine.snapshotMessages()) }
}
const count = (whole: string, part: string) => whole.split(part).length - 1

test('an answer that breaks off is asked for again, and what was finished before stays', async () => {
  const thinking: LanguageModelV4StreamPart[] = [
    { type: 'reasoning-start', id: 'thought' },
    { type: 'reasoning-delta', id: 'thought', delta: 'Discarded.' },
  ]
  const places = {
    'before anything': [],
    'while thinking': thinking,
    'in the middle of a sentence': text('Discarded. It is'),
    'while preparing a call': [{ type: 'tool-input-start', id: 'cut', toolName: 'save' }] as const,
    'right after a call': [...text('Discarded. '), ...call('cut')],
  }
  const ways: Record<string, (parts: LanguageModelV4StreamPart[]) => LanguageModelV4StreamResult> = {
    'the connection drops': (parts) => step(parts, lost),
    'the provider reports an overload': (parts) => step([...parts, { type: 'error', error: error('Busy.') }]),
    'the stream just ends': (parts) => step([...parts, finish('interrupted')]),
  }
  const results: Record<string, unknown> = {}
  const expected: Record<string, unknown> = {}
  for (const [place, parts] of Object.entries(places))
    for (const [way, broken] of Object.entries(ways)) {
      const cut = () => broken([...parts])
      const { outcome, events, prompts, saves, history } = await withoutWaiting(() =>
        turn([() => saving('one'), cut, cut, cut, cut, saved]),
      )
      const same = new Set(prompts.slice(1)).size === 1
      const reply = outcome instanceof Error ? outcome.message : outcome.text
      results[place + ', ' + way] = [reply, shown(events), saves, same, history.includes('Discarded'), leftOpen(events)]
      expected[place + ', ' + way] = ['Saving. \n\nIt is saved.', 'Saving. \n\nIt is saved.', 1, true, false, []]
    }
  assert({
    given: 'a saved example and then answers that break off in different places and ways',
    should: 'send the same request again, save once, and end with one whole reply on screen and in the history',
    actual: results,
    expected,
  })
})

test('a Mac without a network gets its answer once the network is back', async () => {
  const offline = () => {
    throw Object.assign(new TypeError('getaddrinfo ENOTFOUND api.example.com'), { code: 'ENOTFOUND' })
  }
  const empty = () => step([])
  const results = await Promise.all(
    [
      [offline, offline, saved],
      [empty, saved],
      [() => saving('one'), empty, saved],
    ].map((answers) => turn(answers)),
  )
  assert({
    given: 'two failed name lookups, or a connection that closes before anything arrives',
    should: 'ask again and answer',
    actual: results.map(({ outcome, waits }) => [outcome instanceof Error ? outcome.message : outcome.text, waits]),
    expected: [
      ['It is saved.', [2000, 4000]],
      ['It is saved.', [2000]],
      ['Saving. \n\nIt is saved.', [2000]],
    ],
  })
})

test('several finished steps before a break are kept once each, in order', async () => {
  const cut = () => step(text('Discarded.'), lost)
  const { outcome, prompts, history } = await turn([() => saving('a'), () => saving('b'), cut, saved])
  const ids = (from: string) => [...from.matchAll(/"toolCallId":"(\w+)"/g)].map((match) => match[1])
  assert({
    given: 'two finished steps and a third that breaks off',
    should: 'send both steps with the next request and keep both in the history',
    actual: [outcome instanceof Error, ids(prompts.at(-1)!), ids(history)],
    expected: [false, ['a', 'a', 'b', 'b'], ['a', 'a', 'b', 'b']],
  })
})

test('text that broke off goes away even when the new answer starts with a tool', async () => {
  const quiet = () => step([...call('quiet'), finish('tool-calls')])
  const { outcome, events } = await turn([() => step(text('Discarded.'), lost), quiet, saved])
  assert({
    given: 'a sentence that broke off and a new answer that calls a tool before it says anything',
    should: 'show only the text of the new answer',
    actual: [outcome instanceof Error ? outcome.message : outcome.text, shown(events)],
    expected: ['It is saved.', 'It is saved.'],
  })
})

test('an approved action runs once, even when the answer after it breaks off', async () => {
  const cut = () => step(text('Discarded.'), lost)
  const both = () => step([...call('yes', 'send'), ...call('no', 'send'), finish('tool-calls')])
  let asked = 0
  const approve = async () => ({ approved: ++asked === 1, reason: asked === 1 ? 'Go ahead.' : 'Not this one.' })
  const sent = await turn([both, cut, cut, () => saving('one'), cut, saved], { approve })
  asked = 0
  const failed = await turn([both, cut, saved], {
    approve,
    save: () => {
      throw new Error('The example server did not confirm.')
    },
  })
  const prompt = sent.prompts.at(-1)!
  assert({
    given: 'one approved and one declined action, and lost connections right after them and one step later',
    should: 'ask and act once each, and tell the model what each of them came to exactly once',
    actual: [
      sent.outcome instanceof Error ? sent.outcome.message : sent.outcome.text,
      sent.saves,
      [count(prompt, '"toolCallId":"yes"'), count(prompt, '"toolCallId":"no"'), count(prompt, 'Not this one.')],
      new Set(sent.prompts.slice(2, 4)).size,
      failed.outcome instanceof Error ? failed.outcome.message : failed.outcome.text,
      failed.saves,
      count(failed.prompts.at(-1)!, 'The example server did not confirm.'),
    ],
    expected: ['Saving. \n\nIt is saved.', 2, [2, 2, 1], 1, 'It is saved.', 1, 1],
  })
})

test('an approved action without a known result is not asked for again', async () => {
  const asking = () =>
    step([
      { type: 'tool-call', toolCallId: 'yes', toolName: 'send', input: '{}', providerExecuted: true },
      { type: 'tool-approval-request', approvalId: 'approval', toolCallId: 'yes' },
      finish('tool-calls'),
    ])
  const { outcome, prompts, waits } = await turn([asking, () => step(text('It is'), lost), saved], {
    approve: async () => ({ approved: true, reason: 'Go ahead.' }),
  })
  assert({
    given: 'an approved action that the model provider runs itself, and a lost connection right after',
    should: 'stop there, because asking again could run it twice',
    actual: [(outcome as TurnError).message, prompts.length, waits.length],
    expected: ['The socket connection was closed unexpectedly.', 2, 0],
  })
})

test('a connection that stays away ends the turn after about a minute and keeps the text that arrived', async () => {
  const away = () => step([], lost)
  const { outcome, events, waits, saves, history } = await withoutWaiting(() =>
    turn([() => saving('one'), () => step(text('It is'), lost), away]),
  )
  const failure = outcome as TurnError
  assert({
    given: 'an answer that breaks off and a connection that does not come back',
    should: 'wait longer each time, then fail with the text and the finished work still there',
    actual: [waits, failure.message, failure.partialText, shown(events), failure.isRetryable, saves],
    expected: [
      [2000, 4000, 8000, 16000, 32000],
      'The socket connection was closed unexpectedly.',
      'Saving. \n\nIt is',
      'Saving. \n\nIt is',
      true,
      1,
    ],
  })
  assert({
    given: 'the history the next message builds on',
    should: 'hold the saved example once',
    actual: count(history, '"type":"tool-result"'),
    expected: 1,
  })
})

test('progress between breaks earns new tries', async () => {
  const cut = () => step(text('Discarded.'), lost)
  const answers = Array.from({ length: 4 }, (_, i) => [cut, cut, () => saving('save-' + i)]).flat()
  const { outcome, saves, waits } = await turn([...answers, cut, saved])
  assert({
    given: 'nine lost connections, never more than two in a row',
    should: 'finish the turn',
    actual: [outcome instanceof Error, saves, Math.max(...waits), waits.length],
    expected: [false, 4, 4000, 9],
  })
})

test('Sky does not ask again when waiting would not help', async () => {
  const cases: Record<string, [Error, number?]> = {
    'a refused request': [error('Invalid input.', false, 400)],
    'an account that has run out': [error('You exceeded your current quota.', true, 429)],
    'three requests without any answer': [new NoAnswerError('No response after 3 attempts.')],
    'an unknown failure': [new Error('Unclassified failure.')],
    'retries turned off': [lost, 0],
  }
  const actual = Object.entries(cases).map(([name, [problem, maxRetries]]) => [name, problem, maxRetries] as const)
  assert({
    given: 'an answer that ends with each of these',
    should: 'fail at once with the text that arrived, and say whether a later attempt can work',
    actual: await Promise.all(
      actual.map(async ([name, problem, maxRetries]) => {
        const { outcome, prompts, waits } = await turn([() => step(text('It is'), problem)], { maxRetries })
        const failure = outcome as TurnError
        return [name, prompts.length, waits.length, failure.partialText, failure.isRetryable]
      }),
    ),
    expected: [
      ['a refused request', 1, 0, 'It is', false],
      ['an account that has run out', 1, 0, 'It is', true],
      ['three requests without any answer', 1, 0, 'It is', true],
      ['an unknown failure', 1, 0, 'It is', false],
      ['retries turned off', 1, 0, 'It is', true],
    ],
  })
})

test('the step limit and the token counts span a break', async () => {
  const cut = () => step(text('Discarded.'), lost)
  const { outcome, prompts } = await turn([() => saving('a', 10), cut, () => saving('b', 20), cut, saved], {
    maxSteps: 2,
  })
  if (outcome instanceof Error) throw outcome
  assert({
    given: 'a limit of two steps and a break after each of them',
    should: 'close after two steps, count every finished step and measure the context at the first request',
    actual: [outcome.cutShort, prompts.length, outcome.usage.input, outcome.requestTokens],
    expected: ['steps', 5, 31, 10],
  })
})

test('Stop ends the wait and keeps the text that arrived', async () => {
  const started = performance.now()
  const { outcome, prompts } = await turn([() => step(text('It is'), lost)], { stop: true })
  if (outcome instanceof Error) throw outcome
  assert({
    given: 'Stop while Sky waits two seconds to ask again',
    should: 'stop at once and send nothing more',
    actual: [outcome.stopped, outcome.text, prompts.length, performance.now() - started < 1500],
    expected: [true, 'It is\n\n*Response stopped.*', 1, true],
  })
})

/** What each provider sends: the first events of an answer, and how it goes on when nothing breaks. */
const wire = {
  claude: [
    [
      { type: 'message_start', message: { id: 'm', role: 'assistant', content: [], usage: { input_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'It is' } },
    ],
    [
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' saved.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ],
  ],
  openai: [
    [
      { type: 'response.created', response: { id: 'r', created_at: 1, model: 'example' } },
      { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'i' } },
      { type: 'response.output_text.delta', item_id: 'i', delta: 'It is' },
    ],
    [
      { type: 'response.output_text.delta', item_id: 'i', delta: ' saved.' },
      { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'i' } },
      { type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } },
    ],
  ],
  gemini: [
    [{ candidates: [{ content: { role: 'model', parts: [{ text: 'It is' }] } }] }],
    [{ candidates: [{ content: { role: 'model', parts: [{ text: ' saved.' }] }, finishReason: 'STOP' }] }],
  ],
}

test('every provider: an answer cut off on the network is noticed and asked for again', async () => {
  const cuts = ['drops', 'goes silent', 'ends early'] as const
  const cases = (Object.keys(wire) as (keyof typeof wire)[]).flatMap((who) => cuts.map((cut) => ({ who, cut })))
  const outcomes = await Promise.all(
    cases.map(async ({ who, cut }) => {
      let requests = 0
      const server = createServer((request, response) => {
        request.resume()
        const [start, rest] = wire[who]
        const whole = ++requests > 1
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const event of whole ? [...start, ...rest] : start)
          response.write(`${'type' in event ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`)
        if (whole || cut === 'ends early') response.end()
        else if (cut === 'drops') setTimeout(() => response.destroy(), 20)
      })
      await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
      const settings = {
        apiKey: 'example',
        baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        fetch: withStreamIdleGuard(fetch, { idleMs: 500 }),
      }
      const model = {
        claude: () => createAnthropic(settings)('example'),
        openai: () => createOpenAI(settings)('example'),
        gemini: () => createGoogle(settings)('example'),
      }[who]()
      const events: ChatEngineEvent[] = []
      const engine = new ChatEngine({
        model: { model },
        approvalHandler: async () => ({ approved: false, reason: 'Unused.' }),
        onEvent: (event) => events.push(event),
        retryWait: async () => {},
      })
      engine.appendUserMessage('Is the example saved?')
      try {
        const { text } = await engine.runTurn({ instructions: ['Test assistant.'], tools: {}, toolApproval: {} })
        return [who, cut, text, shown(events), events.filter((event) => event.type === 'retrying').length]
      } catch (problem) {
        return [who, cut, (problem as TurnError).message]
      } finally {
        server.closeAllConnections()
        server.close()
      }
    }),
  )
  assert({
    given: 'answers from Claude, OpenAI and Gemini that drop, go silent or end early halfway',
    should: 'ask once more and show one whole answer',
    actual: outcomes,
    expected: cases.map(({ who, cut }) => [who, cut, 'It is saved.', 'It is saved.', 1]),
  })
})
