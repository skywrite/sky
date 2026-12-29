import { generateText, Output, tool, wrapLanguageModel } from 'ai'
import { z } from 'zod'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import ChatEngine, { TurnError } from '#shared/models/Chat/ChatEngine/mod.ts'
import { assert, test } from '#test'
import type { GeminiRequest } from './geminiContinuation.ts'
import { createGeminiProvider } from './llm/geminiProvider.ts'
import type { GeminiReply } from './llm/geminiStreamFetch.ts'
import { type AIUsageRecord, usageMeter } from './usageLog.ts'

const limit = 'MAX_TOKENS'
function event(parts: Record<string, unknown>[], finishReason?: string, continuationToken?: string): GeminiReply {
  return {
    candidates: [{ content: { role: 'model', parts }, finishReason, continuationToken }],
    usageMetadata: {
      promptTokenCount: 1000,
      cachedContentTokenCount: 500,
      thoughtsTokenCount: finishReason === limit ? 60_000 : 3,
      candidatesTokenCount: finishReason === limit ? 5536 : 7,
    },
  }
}

const cutoff = event([], limit, 'atlas-continuation')
const save = { functionCall: { name: 'save', args: { value: 'Atlas' } }, thoughtSignature: 'sample' }
const done = event([{ text: 'Saved.' }], 'STOP')

function fixture(replies: Array<GeminiReply[] | Response>, contextWindow?: number) {
  const requests: GeminiRequest[] = []
  const provider = createGeminiProvider({
    secrets: new TestSecretsProvider({ 'gemini/main': createSecret('test-key') }),
    contextWindow,
    fetch: (async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as GeminiRequest)
      const reply = replies.shift()
      if (!reply) throw new Error('Unexpected Gemini request')
      if (reply instanceof Response) return reply
      const data = reply.map((item) => 'data: ' + JSON.stringify(item) + '\n\n').join('')
      return new Response(data, { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  const records: AIUsageRecord[] = []
  const model = {
    model: wrapLanguageModel({
      model: provider('gemini-4-neon'),
      middleware: usageMeter({ provider: 'gemini', model: 'gemini-4-neon' }, (record) => {
        records.push(record)
      }),
    }),
    maxRetries: 0,
    providerOptions: { google: { thinkingConfig: { thinkingLevel: 'high' } } },
  }
  return { requests, model, records }
}

test('Gemini continues before validating structured output and reports both requests', async () => {
  const { requests, model, records } = fixture(
    [[event([{ text: '{"title":"At' }], limit, 'resume')], [event([{ text: 'las"}' }], 'STOP')]],
    90_000,
  )
  const answer = await generateText({
    ...model,
    prompt: 'Return a title.',
    output: Output.object({ schema: z.object({ title: z.string() }) }),
  })
  const first = requests[0]!
  assert({
    given: 'a JSON string split inside a value, with a smaller preset window',
    should: 'resume only the suffix with the same schema, count both calls and validate once',
    actual: [
      records.map(({ finishReason, output }) => [finishReason, output]),
      answer.output,
      answer.finishReason,
      answer.usage.inputTokens,
      answer.usage.inputTokenDetails.cacheReadTokens,
      answer.usage.outputTokens,
      answer.usage.outputTokenDetails.reasoningTokens,
      requests.slice(1),
    ],
    expected: [
      [
        ['length', 65536],
        ['stop', 10],
      ],
      { title: 'Atlas' },
      'stop',
      2000,
      1000,
      65_546,
      60_003,
      [
        {
          ...first,
          continuationToken: 'resume',
          generationConfig: { ...first.generationConfig, maxOutputTokens: 89_000 },
        },
      ],
    ],
  })
})

async function conversation(replies: Array<GeminiReply[] | Response>, contextWindow?: number) {
  const { requests, model, records } = fixture(replies, contextWindow)
  const values: string[] = []
  const engine = new ChatEngine({
    model,
    approvalHandler: async () => ({ approved: false, reason: 'Unused.' }),
    retryWait: async () => {},
  })
  engine.appendUserMessage('Save the sample once.')
  const outcome = await engine
    .runTurn({
      instructions: ['Use the sample tool.'],
      tools: {
        save: tool({
          inputSchema: z.object({ value: z.string() }),
          execute: async ({ value }) => {
            values.push(value)
            return { saved: true }
          },
        }),
      },
      toolApproval: {},
    })
    .catch((error: unknown) => {
      if (error instanceof TurnError) return error
      throw error
    })
  return { values, requests, outcome, records }
}

test('A tool can follow a Gemini continuation without replaying any part of the step', async () => {
  const { values, requests, outcome, records } = await conversation([[cutoff], [event([save], 'STOP')], [done]])
  const first = requests[0]!
  assert({
    given: 'a thought-only cutoff followed by a signed tool call in the suffix',
    should: 'deliver the call once with its signature, then use the tool result for the next step',
    actual: [
      values,
      records.map(({ finishReason, output }) => [finishReason, output]),
      outcome instanceof TurnError ? undefined : outcome.requestTokens,
      requests.length,
      requests[1],
      JSON.stringify(requests[2]?.contents).includes('sample'),
      outcome instanceof TurnError ? outcome.message : outcome.text,
    ],
    expected: [
      ['Atlas'],
      [
        ['length', 65536],
        ['tool-calls', 10],
        ['stop', 10],
      ],
      1000,
      3,
      {
        ...first,
        continuationToken: 'atlas-continuation',
        generationConfig: { ...first.generationConfig, maxOutputTokens: 131_072 },
      },
      true,
      'Saved.',
    ],
  })
})

test('A later Gemini cutoff resumes only that step of a tool loop', async () => {
  const { values, requests, outcome } = await conversation([
    [event([save], 'STOP')],
    [event([{ text: 'Sa' }], limit, 'suffix')],
    [event([{ text: 'ved.' }], 'STOP')],
  ])
  assert({
    given: 'a completed tool call and a cutoff in the next reply',
    should: 'keep the result in the request and stream one answer without repeating the effect',
    actual: [
      values,
      requests.length,
      requests[1]?.contents,
      requests[2]?.continuationToken,
      outcome instanceof TurnError ? outcome.message : outcome.text,
      outcome instanceof TurnError ? undefined : outcome.heldTokens,
    ],
    expected: [['Atlas'], 3, requests[2]?.contents, 'suffix', 'Saved.', 66_546],
  })
})

test('Incomplete or ambiguous steps cannot invoke tools', async () => {
  for (const [reason, replies, count] of [
    ['a complete-looking tool in the cutoff', [[event([save], limit, 'unsafe')]], 1],
    ['a separate cutoff after the arguments', [[event([save]), cutoff]], 1],
    ['another cutoff on the suffix', [[cutoff], [event([save], limit, 'again')]], 2],
    ['a missing token', [[event([{ text: 'Partial' }], limit)]], 1],
    ['an unusable token', [[event([], limit, '  ')]], 1],
    ['no remaining window', [[cutoff]], 1],
  ] as const) {
    const { values, requests, outcome } = await conversation(
      replies.map((part) => [...part]),
      reason === 'no remaining window' ? 66_536 : undefined,
    )
    assert({
      given: reason,
      should: 'report the limit and avoid acting on unfinished content',
      actual: [values, requests.length, outcome instanceof TurnError && outcome.message.includes('output limit')],
      expected: [[], count, true],
    })
  }
})

test('A refused continuation cannot replay a completed tool', async () => {
  const { values, requests, outcome, records } = await conversation([
    [event([save], 'STOP')],
    [cutoff],
    Response.json({ error: { message: 'Private content' } }, { status: 403 }),
  ])
  assert({
    given: 'the relay denies a second request after a tool completed',
    should: 'stop at the denial and report only its status',
    actual: [
      values,
      requests.length,
      records.map(({ output }) => output),
      outcome instanceof TurnError && outcome.message.includes('403'),
      outcome instanceof TurnError && outcome.message.includes('Private content'),
    ],
    expected: [['Atlas'], 3, [10, 65536], true, false],
  })
})
