import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { createGeminiProvider } from '#shared/ai/llm/geminiProvider.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { DraftRevisionFailure, writingDraftTools } from './draftChat.ts'
import { createVoiceIntelligence } from './intelligence.ts'
import { runGhostwriter, writerModel } from './model.ts'
import { failure, voiceFixture } from './testHelpers.ts'
import type { WriterModel } from './types.ts'

const input = { meaning: 'Atlas is ready.', rules: 'Be direct.', lessons: [], examples: [] }
const complete = JSON.stringify({ draft: 'Atlas is ready.' })

function reply(text: string, finishReason = 'STOP', continuationToken?: string) {
  const limited = finishReason === 'MAX_TOKENS'
  const events = [
    { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: 'Checking the wording.' }] } }] },
    {
      candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason, continuationToken }],
      usageMetadata: {
        promptTokenCount: 1024,
        thoughtsTokenCount: limited ? 65_536 - text.length : 20,
        candidatesTokenCount: text.length,
      },
    },
  ]
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function gemini(...replies: (Response | (() => Response))[]) {
  const calls: {
    generationConfig: {
      responseJsonSchema: unknown
      maxOutputTokens?: number
      thinkingConfig: { thinkingLevel: string }
    }
    continuationToken?: string
  }[] = []
  const provider = createGeminiProvider({
    secrets: new TestSecretsProvider({ 'gemini/main': createSecret('test-key') }),
    fetch: (async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)))
      const response = replies.shift()
      if (!response) throw new Error('Unexpected Gemini request')
      return typeof response === 'function' ? response() : response
    }) as typeof fetch,
  })
  const selected: ResolvedModel = {
    model: provider('gemini-4-neon'),
    providerOptions: { google: { thinkingConfig: { thinkingLevel: 'xhigh' }, serviceTier: 'standard' } },
    maxRetries: 0,
  }
  return { calls, selected, writer: createVoiceIntelligence(() => selected) }
}

test('Ghostwriter resumes a Gemini draft before the SDK parses its structured output', async () => {
  for (const prefix of ['', '{"draft":"Atlas ']) {
    const { calls, selected, writer } = gemini(
      reply(prefix, 'MAX_TOKENS', 'resume-atlas'),
      reply(complete.slice(prefix.length)),
    )
    selected.contextWindow = 100_000
    const result = await writer.draft(input)
    const first = calls[0]!
    assert({
      given: prefix ? 'a cutoff inside a JSON string' : 'the full first response spent thinking',
      should: 'join the draft once, retaining the schema, prompt and effort inside the remaining window',
      actual: [result, !!first.generationConfig.responseJsonSchema, calls.slice(1)],
      expected: [
        { draft: 'Atlas is ready.', agentModel: { model: 'gemini-4-neon', effort: 'xhigh' } },
        true,
        [
          {
            ...first,
            generationConfig: { ...first.generationConfig, maxOutputTokens: 98_976 },
            continuationToken: 'resume-atlas',
          },
        ],
      ],
    })
  }
})

test('a Gemini cutoff without a token gets one fresh attempt with the next lower effort', async () => {
  const { calls, selected, writer } = gemini(reply('{"draft":"Discard this', 'MAX_TOKENS'), reply(complete))
  const reports: WriterModel[] = []
  const result = await runGhostwriter({ onModel: (model) => reports.push(model) }, () => writer.draft(input))
  const first = calls[0]!
  assert({
    given: 'Gemini cannot continue an incomplete draft',
    should: 'preserve the request, label the actual writer and leave the shared selection alone',
    actual: [result, reports.map((model) => model.effort), writerModel(selected).effort, calls.slice(1)],
    expected: [
      { draft: 'Atlas is ready.', agentModel: { model: 'gemini-4-neon', effort: 'high' } },
      ['xhigh', 'high'],
      'xhigh',
      [
        {
          ...first,
          generationConfig: {
            ...first.generationConfig,
            thinkingConfig: { ...first.generationConfig.thinkingConfig, thinkingLevel: 'high' },
          },
        },
      ],
    ],
  })
})

test('an explicit limit or a second cutoff stops the writer even if the last JSON looks complete', async () => {
  for (const explicit of [true, false]) {
    const { calls, selected, writer } = gemini(
      reply('', 'MAX_TOKENS', 'resume-atlas'),
      reply(complete, 'MAX_TOKENS', 'again'),
    )
    if (explicit) selected.maxOutputTokens = 65_536
    const error = await failure(writer.draft(input))
    assert({
      given: explicit ? 'a preset with a hard limit' : 'another cutoff after resuming the draft',
      should: 'report the output limit and keep unfinished text out of the draft',
      actual: [calls.map((call) => call.generationConfig.maxOutputTokens), error.includes('output limit')],
      expected: [explicit ? [65_536] : [undefined, 131_072], true],
    })
  }
})

test('a failed Gemini edit preserves the original and its retry saves only one completed version', async () => {
  const { calls, selected, writer } = gemini(
    reply('', 'MAX_TOKENS'),
    reply(complete, 'MAX_TOKENS', 'another-token'),
    reply('', 'MAX_TOKENS'),
    reply(complete),
  )
  selected.providerOptions = { google: { thinkingConfig: { thinkingLevel: 'high' } } }
  const fixture = await voiceFixture({ draft: writer.draft })
  try {
    const original = 'I wanted to tell you that Atlas is ready.'
    const { id } = await fixture.drafts.start({ meaning: original }, original, 'chat:sample')
    const hooks = {
      context: { instructions: '', conversation: [] },
      writingDrafts: { list: () => [{ id, turn: 1 }], focus: () => id, link: async () => {} },
    }
    const edit = { draftId: id, draftRevision: 1, instruction: 'Make it shorter.' }
    const failed = await writingDraftTools(hooks, fixture.drafts)
      .draft(edit)
      .catch((error: unknown) => error)
    const afterFailure = await fixture.drafts.require(id)
    if (!(failed instanceof DraftRevisionFailure)) throw new Error('Expected a retryable edit failure')
    await writingDraftTools(hooks, fixture.drafts).draft(failed.retry)
    const saved = await fixture.drafts.require(id)
    assert({
      given: 'two cutoffs and then a separate retry of the same edit',
      should: 'start each edit at the requested effort and save only the successful writer and words',
      actual: [
        failed.draft,
        afterFailure.revision,
        calls.map((call) => call.generationConfig.thinkingConfig.thinkingLevel),
        saved.versions.map((version) => [version.text, version.agentModel?.effort]),
      ],
      expected: [
        original,
        1,
        ['high', 'medium', 'high', 'medium'],
        [
          [original, undefined],
          ['Atlas is ready.', 'medium'],
        ],
      ],
    })
  } finally {
    await fixture.dispose()
  }
})

test('stopping a draft at the cutoff prevents another Gemini request', async () => {
  const stop = new AbortController()
  const { writer, calls } = gemini(() => {
    stop.abort(new Error('Stopped by owner.'))
    return reply('', 'MAX_TOKENS', 'resume-atlas')
  })
  assert({
    given: 'Stop as the first response arrives',
    should: 'propagate cancellation without continuing or retrying',
    actual: [await failure(writer.draft(input, stop.signal)), calls.length],
    expected: ['Stopped by owner.', 1],
  })
})

test('a cutoff is distinct from a refusal, a provider error or an invalid draft', async () => {
  for (const [response, reason] of [
    [reply(complete, 'SAFETY'), 'declined'],
    [reply(complete, 'OTHER'), 'stopped'],
    [reply('{"draft":12}'), 'schema'],
    [
      Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Access denied' } }, { status: 403 }),
      'Access denied',
    ],
  ] as const) {
    const { writer, calls } = gemini(response)
    const error = await failure(writer.draft(input))
    assert({
      given: `a Gemini response with a different failure (${reason})`,
      should: 'reject the reply without retrying it at another effort',
      actual: [calls.length, error.includes(reason)],
      expected: [1, true],
    })
  }
})
