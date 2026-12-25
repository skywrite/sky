import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { assert, test } from '#test'
import { interpret, queryModel } from './interpret.ts'
import { followUpSeparator } from './types.ts'

test('a collection refinement runs a read-only ChatEngine turn over the previous search', async () => {
  const response = '{ meetings(where:{whoContains:"@ref2",bodyContains:"trail signs"}){path} }'
  const model = new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 'query' },
          { type: 'text-delta', id: 'query', delta: response },
          { type: 'text-end', id: 'query' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: undefined },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 4, text: 4, reasoning: 0 },
            },
          },
        ],
      }),
    }),
  })
  const request = 'Meetings with Jay'
  const refinement = 'Only trail signs'
  const query = ['All meetings', request, refinement].join(followUpSeparator)
  const keys = new Map([['@ref1', 'Atlas Team']])
  const result = await interpret(refinement, new AbortController().signal, queryModel({ model }), { hints: [], keys }, [
    { request: 'All meetings', graphql: '{ meetings { path } }' },
    { request, graphql: '{ meetings(where:{whoContains:"Jane Doe"}) {path} }' },
  ])
  const call = model.doStreamCalls[0]!
  const turns = call.prompt.filter((m) => m.role !== 'system')
  assert({
    given: 'an earlier alias that fell out of the current hints',
    should:
      'supply only the masked proposal and the owner’s requests, then validate and resolve the next query locally',
    actual: [
      model.doStreamCalls.length,
      call.tools?.length ?? 0,
      turns.map((m) => m.role),
      JSON.stringify(turns[2]).includes(request),
      JSON.stringify(turns[3]).includes('@ref2'),
      JSON.stringify(turns[4]).includes(refinement),
      JSON.stringify(turns).includes('Jane Doe'),
      JSON.stringify(turns).includes('Atlas Team'),
      result?.rule[2].includes('whoContains: "Jane Doe"'),
      result?.rule[2].includes('bodyContains: "trail signs"'),
      result?.rule[1],
      keys.size,
    ],
    expected: [
      1,
      0,
      ['user', 'assistant', 'user', 'assistant', 'user'],
      true,
      true,
      true,
      false,
      false,
      true,
      true,
      query,
      1,
    ],
  })
})

test('an invalid previous collection query cannot seed the conversation', async () => {
  let asked = false
  const accepted = await interpret(
    'Only Monday',
    new AbortController().signal,
    async () => {
      asked = true
      return '{ meetings { path } }'
    },
    undefined,
    [{ request: 'Atlas calls', graphql: 'mutation { change { path } }' }],
  ).then(
    () => true,
    () => false,
  )
  assert({
    given: 'a malformed earlier search',
    should: 'reject it before the model sees it',
    actual: [accepted, asked],
    expected: [false, false],
  })
})

test('broad topics skip the query model while constrained requests and follow-ups still use it', async () => {
  const seen: string[] = []
  const model = async ({ query }: { query: string }) => {
    seen.push(query)
    if (query === 'offline maps this summer') throw new Error('Unavailable')
    if (query === 'only meetings') return '{ documents(where: { topic: "Atlas", type: "meeting" }) { path } }'
    if (query === 'drop topic') return '{ meetings { path } }'
    return '{ meetings { path } }'
  }
  const signal = new AbortController().signal
  const plain = await interpret('Atlas', signal, model)
  const phrased = await interpret('all documents about offline maps', signal, model)
  const failed = await interpret('offline maps this summer', signal, model).then(
    () => false,
    () => true,
  )
  const history = plain ? [{ request: plain.rule[1], graphql: plain.rule[2] }] : []
  const narrowed = await interpret('only meetings', signal, model, undefined, history)
  const drifted = await interpret('drop topic', signal, model, undefined, history)
  assert({
    given: 'unqualified topics, a time-constrained request and topic follow-ups',
    should: 'build topic queries locally, send constrained queries to the model and keep the topic across follow-ups',
    actual: [
      plain?.label,
      plain?.rule[2].includes('topic: "Atlas"'),
      phrased?.label,
      phrased?.rule[2].includes('topic: "offline maps"'),
      failed,
      narrowed?.label,
      drifted,
      seen,
    ],
    expected: [
      'Documents · about “Atlas”',
      true,
      'Documents · about “offline maps”',
      true,
      true,
      'Documents · about “Atlas” · type “meeting”',
      null,
      ['offline maps this summer', 'only meetings', 'drop topic'],
    ],
  })
})
