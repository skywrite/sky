import { spyOn } from 'bun:test'
import { createAnthropic } from '@ai-sdk/anthropic'
import { generateText, jsonSchema, Output, streamText } from 'ai'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { createSecret } from '#lib/secrets/marshal.ts'
import type { SkyConfig } from '#shared/config/types.ts'

test('custom reasoning presets suppress unsupported sampling without an explicit thinking option', () => {
  const presets = [
    defineProfile({ provider: 'openai', model: 'gpt-6-astra' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.1-sol' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.2-astra' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.2-sol' }),
    defineProfile({ provider: 'openai', model: 'gpt-6.3-astra' }),
    defineProfile({ provider: 'anthropic', model: 'claude-sonnet-5' }),
    defineProfile({ provider: 'anthropic', model: 'claude-sonnet-5-5' }),
    defineProfile({ provider: 'anthropic', model: 'claude-haiku-5-5' }),
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-2' }),
    defineProfile({ provider: 'gemini', model: 'gemini-4-neon' }),
    defineProfile({ provider: 'subq', model: 'subq-savant-1.4' }),
  ]
  assert({
    given: 'roles assigned to reasoning presets without a thinking option',
    should: 'drop caller sampling settings while preserving output limits',
    actual: presets.map((preset) => {
      const resolved = resolveProfile(preset, { temperature: 0, topP: 1, maxOutputTokens: 1000 })
      return [resolved.temperature, resolved.topP, resolved.maxOutputTokens]
    }),
    expected: presets.map(() => [undefined, undefined, 1000]),
  })
})
import { assert, test } from '#test'
import { withShippedConfig } from '#test/shippedConfig.ts'
import { forgetKey } from './keychainAuthFetch.ts'
import { PROVIDER_KEYS } from './llm/providerKeys.ts'
import {
  aiModel,
  aiModelByProfile,
  aiModelId,
  defineProfile,
  getAllProfiles,
  getProfile,
  getRoles,
  KNOWN_PROVIDERS,
  resolveProfile,
  roleProfile,
  taskProfile,
  type ResolvedModel,
} from './models.ts'

withShippedConfig()

test('language-model adapters set a deliberate fetch idle policy and forward caller cancellation', async () => {
  const keys = Object.values(PROVIDER_KEYS).map(({ secret }) => secret)
  for (const key of keys) forgetKey(key)
  const list = spyOn(KeychainSecretsProvider.prototype, 'list').mockImplementation(async (category) =>
    keys.filter((key) => key.category === category).map((key) => ({ ...key, type: 'secret' })),
  )
  const get = spyOn(KeychainSecretsProvider.prototype, 'get').mockResolvedValue(createSecret('atlas-test-key'))
  try {
    for (const provider of KNOWN_PROVIDERS) {
      const abort = new AbortController()
      const cancelOnFetch = (async (_input: RequestInfo | URL): Promise<Response> => {
        abort.abort()
        throw abort.signal.reason
      }) as typeof fetch
      const request = spyOn(globalThis, 'fetch').mockImplementation(cancelOnFetch)
      try {
        const stream = streamText({
          ...resolveProfile({ provider, model: 'atlas-test-model' }),
          prompt: 'Say hello.',
          abortSignal: abort.signal,
          maxRetries: 0,
          onError: () => {},
        })
        await Promise.resolve(stream.text).catch(() => {})
        const init = request.mock.calls[0]?.[1] as (RequestInit & { timeout?: number | boolean }) | undefined
        assert({
          given: `a streamed call through the ${provider} adapter`,
          should: 'override the runtime idle default and pass through cancellation',
          actual: { requests: request.mock.calls.length, timeout: init?.timeout, aborted: init?.signal?.aborted },
          expected: { requests: 1, timeout: provider === 'anthropic' ? false : 20 * 60_000, aborted: true },
        })
      } finally {
        request.mockRestore()
      }
    }
  } finally {
    list.mockRestore()
    get.mockRestore()
    for (const key of keys) forgetKey(key)
  }
})

test('local compatible models keep a provider identity separate from OpenAI token counting', () => {
  const resolved = resolveProfile(
    defineProfile({ provider: 'lm-studio', model: 'synthetic-model', contextWindow: 8000 }),
  )
  assert({
    given: 'a local Responses-compatible model without OpenAI’s counting endpoint',
    should: 'retain the local capacity estimate and avoid OpenAI-only options',
    actual: typeof resolved.model === 'string' ? resolved.model : resolved.model.provider,
    expected: 'lm-studio.responses',
  })
})

test('preset effort is inherited, overridden for one call, and never mutated', () => {
  const profile = defineProfile({
    provider: 'openai',
    model: 'gpt-6-astra',
    options: { reasoningEffort: 'xhigh', serviceTier: 'priority' },
  })
  const override = resolveProfile(profile, { effort: 'medium' })
  const inherited = resolveProfile(profile, { effort: 'default' })
  assert({
    given: 'a call with medium effort followed by a default call',
    should: 'keep the preset and unrelated provider options intact',
    actual: [override.providerOptions?.openai, inherited.providerOptions?.openai, profile.options],
    expected: [
      { reasoningEffort: 'medium', serviceTier: 'priority' },
      { reasoningEffort: 'xhigh', serviceTier: 'priority' },
      { reasoningEffort: 'xhigh', serviceTier: 'priority' },
    ],
  })
  assert({
    given: 'an Anthropic preset overridden to max',
    should: 'route effort to the Anthropic provider and preserve thinking',
    actual: resolveProfile(
      defineProfile({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        options: { effort: 'medium', thinking: { type: 'adaptive' } },
      }),
      { effort: 'max', temperature: 0 },
    ).providerOptions,
    expected: { anthropic: { effort: 'max', thinking: { type: 'adaptive' } } },
  })
  let rejected = false
  try {
    resolveProfile(defineProfile({ provider: 'lm-studio', model: 'google/gemma-4-e4b' }), { effort: 'high' })
  } catch {
    rejected = true
  }
  assert({
    given: 'an unsupported effort override',
    should: 'reject it before creating a provider request',
    actual: rejected,
    expected: true,
  })
})

test('role assignments resolve the current preset, including overridden built-ins', () => {
  const config: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { reasoning: 'deep-work' },
    profiles: {
      'deep-work': { provider: 'openai', model: 'gpt-6-astra', options: { reasoningEffort: 'high' } },
      'default-sonnet-5.5': { provider: 'anthropic', model: 'claude-sonnet-5-5', options: { effort: 'low' } },
    },
  }
  const before = getProfile(getRoles(config).reasoning, config)
  config.roles!.reasoning = 'default-sonnet-5.5'
  const after = getProfile(getRoles(config).reasoning, config)
  assert({
    given: 'a role reassigned to a customized built-in preset',
    should: 'use the latest assignment and preset options while keeping the model window',
    actual: [before.model, after.model, after.options, after.contextWindow, getRoles(config).fast],
    expected: ['gpt-6-astra', 'claude-sonnet-5-5', { effort: 'low' }, 1_000_000, 'default-haiku-5.5'],
  })
})

function modelId(m: ResolvedModel['model']): string {
  return (m as { modelId: string }).modelId
}

test('aiModel resolves a role to its baseline profile model', () => {
  assert({
    given: 'the chat role',
    should: 'resolve to the gpt-6.1-sol profile model',
    actual: modelId(aiModel('chat').model),
    expected: 'gpt-6.1-sol',
  })
  assert({
    given: 'the frontier role',
    should: 'resolve to the fable-5.2 profile model at xhigh effort',
    actual: [
      roleProfile('frontier', { models: { strong: '', fast: '', transcription: '' } }),
      modelId(aiModel('frontier').model),
      aiModel('frontier').providerOptions?.['anthropic']?.['effort'],
      aiModel('frontier').contextWindow,
    ],
    expected: ['default-fable-5.2', 'claude-fable-5-2', 'xhigh', 1_000_000],
  })
  assert({
    given: 'the reasoning role',
    should: 'resolve to the opus-5.5 profile model',
    actual: modelId(aiModel('reasoning').model),
    expected: 'claude-opus-5-5',
  })
  assert({
    given: 'the fast role',
    should: 'resolve to the haiku-5.5 profile model',
    actual: modelId(aiModel('fast').model),
    expected: 'claude-haiku-5-5',
  })
  assert({
    given: 'the balanced role',
    should: 'resolve to the sonnet-5.5 profile model',
    actual: modelId(aiModel('balanced').model),
    expected: 'claude-sonnet-5-5',
  })
  assert({
    given: 'the vision role',
    should: 'resolve to the sonnet-5.5 profile model',
    actual: modelId(aiModel('vision').model),
    expected: 'claude-sonnet-5-5',
  })
})

test('aiModelId exposes the model id behind a role', () => {
  assert({
    given: 'the reasoning role',
    should: 'return the canonical model id for recording in output',
    actual: aiModelId('reasoning'),
    expected: 'claude-opus-5-5',
  })
})

test('option-less baseline profiles carry no providerOptions', () => {
  assert({
    given: 'a baseline profile with no options (the balanced role)',
    should: 'omit providerOptions (behaviour-preserving)',
    actual: aiModel('balanced').providerOptions,
    expected: undefined,
  })
})

test('the reasoning role carries the opus-5 effort/thinking options', () => {
  assert({
    given: 'the reasoning role after the opus-5 repoint',
    should: 'carry effort xhigh under providerOptions.anthropic',
    actual: aiModel('reasoning').providerOptions?.['anthropic']?.['effort'],
    expected: 'xhigh',
  })
})

test('resolveProfile demuxes generic settings from provider-specific options', () => {
  const profile = defineProfile({
    provider: 'anthropic',
    model: 'claude-opus-4-8',
    options: { temperature: 0, maxOutputTokens: 1000, effort: 'high' },
  })
  const resolved = resolveProfile(profile)

  assert({
    given: 'a generic call setting (temperature)',
    should: 'hoist it to the top level',
    actual: resolved.temperature,
    expected: 0,
  })
  assert({
    given: 'a generic call setting (maxOutputTokens)',
    should: 'hoist it to the top level',
    actual: resolved.maxOutputTokens,
    expected: 1000,
  })
  assert({
    given: 'a provider-specific option (effort)',
    should: 'namespace it under providerOptions[provider]',
    actual: resolved.providerOptions?.['anthropic']?.['effort'],
    expected: 'high',
  })
  assert({
    given: 'a provider-specific option (effort)',
    should: 'not leak to the top level',
    actual: (resolved as unknown as Record<string, unknown>)['effort'],
    expected: undefined,
  })
})

test('resolveProfile applies sampling overrides on non-thinking profiles', () => {
  const profile = defineProfile({ provider: 'lm-studio', model: 'google/gemma-4-e4b' })
  const resolved = resolveProfile(profile, { temperature: 0 })

  assert({
    given: 'a temperature override on a profile without thinking',
    should: 'hoist it to the top level',
    actual: resolved.temperature,
    expected: 0,
  })
})

// Guarded on the live reasoning profile: Opus 5.5 rejects temperature/topP/topK outright,
// so a leak here is a 400 in production, not a quality nudge.
test('resolveProfile drops sampling overrides when the profile enables thinking', () => {
  const resolved = aiModelByProfile('default-opus-5.5', { temperature: 0, maxOutputTokens: 4096 })

  assert({
    given: 'a temperature override on a thinking profile',
    should: 'drop it (thinking models reject sampling params)',
    actual: resolved.temperature,
    expected: undefined,
  })
  assert({
    given: 'a non-sampling override on the same call',
    should: 'still apply',
    actual: resolved.maxOutputTokens,
    expected: 4096,
  })
})

// Haiku 5.5's adaptive thinking spent a 64-token cap whole and returned no text, so the fast
// profile turns it off; the model still rejects sampling params with thinking off.
test('default-haiku-5.5 runs without thinking at low effort and still drops sampling', () => {
  const resolved = aiModelByProfile('default-haiku-5.5', { temperature: 0, maxOutputTokens: 64 })
  assert({
    given: 'the default-haiku-5.5 profile with a temperature override',
    should: 'resolve to Haiku 5.5 with thinking off at low effort, a 1M window, and no temperature',
    actual: [
      modelId(resolved.model),
      resolved.providerOptions?.['anthropic'],
      resolved.contextWindow,
      resolved.temperature,
      resolved.maxOutputTokens,
    ],
    expected: ['claude-haiku-5-5', { effort: 'low', thinking: { type: 'disabled' } }, 1_000_000, undefined, 64],
  })
})

test('default-opus-5.5 profile resolves to opus 5.5 with effort/thinking options', () => {
  const resolved = aiModelByProfile('default-opus-5.5')
  assert({
    given: 'the default-opus-5.5 profile',
    should: 'resolve to claude-opus-5',
    actual: modelId(resolved.model),
    expected: 'claude-opus-5-5',
  })
  assert({
    given: 'its effort option',
    should: 'land under providerOptions.anthropic',
    actual: resolved.providerOptions?.['anthropic']?.['effort'],
    expected: 'xhigh',
  })
  assert({
    given: 'its thinking option',
    should: 'land under providerOptions.anthropic as adaptive',
    actual: resolved.providerOptions?.['anthropic']?.['thinking'],
    expected: { type: 'adaptive' },
  })
})

test('the shipped Fable catalog replaces both 5.1 presets with 5.2', () => {
  const profiles = getAllProfiles({ models: { strong: '', fast: '', transcription: '' } })
  assert({
    given: 'the built-in model catalog without user overrides',
    should: 'offer only the Fable 5.2 presets, each with a 1M context window',
    actual: Object.entries(profiles)
      .filter(([name]) => name.startsWith('default-fable-'))
      .map(([name, profile]) => [name, profile.model, profile.contextWindow]),
    expected: [
      ['default-fable-5.2', 'claude-fable-5-2', 1_000_000],
      ['default-fable-5.2-high', 'claude-fable-5-2', 1_000_000],
    ],
  })
})

test('default-fable-5.2 profile resolves to fable 5.2 with effort/thinking options', () => {
  const resolved = aiModelByProfile('default-fable-5.2')
  assert({
    given: 'the default-fable-5.2 profile',
    should: 'resolve to claude-fable-5-2',
    actual: modelId(resolved.model),
    expected: 'claude-fable-5-2',
  })
  assert({
    given: 'its effort option',
    should: 'land under providerOptions.anthropic',
    actual: resolved.providerOptions?.['anthropic']?.['effort'],
    expected: 'xhigh',
  })
  assert({
    given: 'its thinking option',
    should: 'land under providerOptions.anthropic as adaptive, set to answer after earlier content changed',
    actual: resolved.providerOptions?.['anthropic']?.['thinking'],
    expected: { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'drop_block' } },
  })
})

test('default-fable-5.2-high profile resolves to fable 5.2 at effort high', () => {
  const resolved = aiModelByProfile('default-fable-5.2-high')
  assert({
    given: 'the default-fable-5.2-high profile',
    should: 'resolve to claude-fable-5-2',
    actual: modelId(resolved.model),
    expected: 'claude-fable-5-2',
  })
  assert({
    given: 'its effort option',
    should: 'land under providerOptions.anthropic as high',
    actual: resolved.providerOptions?.['anthropic']?.['effort'],
    expected: 'high',
  })
  assert({
    given: 'its thinking option',
    should: 'land under providerOptions.anthropic as adaptive, set to answer after earlier content changed',
    actual: resolved.providerOptions?.['anthropic']?.['thinking'],
    expected: { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'drop_block' } },
  })
})

/** Adaptive thinking as Fable 5.2 receives it: reasoning that no longer matches is dropped, not refused. */
const STALE_REASONING_SET_ASIDE = { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }

test('Fable 5.2 presets serialize adaptive thinking and native structured output', async () => {
  const requests: unknown[][] = []
  const provider = createAnthropic({
    apiKey: 'test-api-key',
    fetch: (async (_input, init) => {
      const request = JSON.parse(String(init?.body))
      requests.push([
        request.model,
        request.output_config?.effort,
        request.thinking,
        request.output_config?.format?.type,
        request.temperature ?? null,
        request.top_p ?? null,
        request.top_k ?? null,
        request.tool_choice?.type ?? null,
      ])
      return Response.json({
        id: 'msg_synthetic',
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [{ type: 'text', text: '{"summary":"Atlas is ready."}' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 20 },
      })
    }) as typeof fetch,
  })
  const summaries: string[] = []
  for (const name of ['default-fable-5.2', 'default-fable-5.2-high']) {
    const profile = getProfile(name, { models: { strong: '', fast: '', transcription: '' } })
    const result = await generateText({
      ...resolveProfile(profile, { temperature: 0, topP: 1, topK: 1 }),
      model: provider(profile.model),
      maxRetries: 0,
      maxOutputTokens: 1024,
      prompt: 'Summarize this synthetic note: Atlas is ready.',
      output: Output.object({
        schema: jsonSchema<{ summary: string }>({
          type: 'object',
          properties: { summary: { type: 'string' } },
          required: ['summary'],
          additionalProperties: false,
        }),
      }),
    })
    summaries.push(result.output.summary)
  }
  assert({
    given: 'both Fable 5.2 presets generating structured output through the installed Anthropic adapter',
    should: 'use the new model and requested effort without sampling parameters or forced tool calls',
    actual: { requests, summaries },
    expected: {
      requests: [
        ['claude-fable-5-2', 'xhigh', STALE_REASONING_SET_ASIDE, 'json_schema', null, null, null, null],
        ['claude-fable-5-2', 'high', STALE_REASONING_SET_ASIDE, 'json_schema', null, null, null, null],
      ],
      summaries: ['Atlas is ready.', 'Atlas is ready.'],
    },
  })
})

test('only the models that refuse a changed history are asked to set stale reasoning aside', () => {
  const adaptive = { type: 'adaptive' } as const
  const setAside = { prefixMismatchBehavior: 'drop_block' } as const
  const profiles = [
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-2', options: { thinking: adaptive } }),
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-2' }),
    defineProfile({
      provider: 'anthropic',
      model: 'claude-mythos-5-2',
      options: { thinking: { type: 'adaptive', display: 'summarized' } },
    }),
    defineProfile({
      provider: 'anthropic',
      model: 'claude-fable-5-2',
      options: { thinking: { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'error' } } },
    }),
    defineProfile({ provider: 'anthropic', model: 'claude-fable-5-1', options: { thinking: adaptive } }),
    defineProfile({ provider: 'anthropic', model: 'claude-opus-5-5', options: { thinking: adaptive } }),
  ]
  assert({
    given:
      'Fable 5.2 and Mythos 5.2, which refuse replayed reasoning once earlier content changed, beside models that do not',
    should: 'add the setting for those two only, with or without a thinking option, and keep a choice the profile made',
    actual: profiles.map((profile) => resolveProfile(profile).providerOptions?.['anthropic']?.['thinking']),
    expected: [
      { type: 'adaptive', blockBinding: setAside },
      { type: 'adaptive', blockBinding: setAside },
      { type: 'adaptive', display: 'summarized', blockBinding: setAside },
      { type: 'adaptive', blockBinding: { prefixMismatchBehavior: 'error' } },
      adaptive,
      adaptive,
    ],
  })
})

test('a Fable 5.2 request carries the beta header its stale-reasoning setting needs', async () => {
  const sent: unknown[][] = []
  const provider = createAnthropic({
    apiKey: 'test-api-key',
    fetch: (async (_input, init) => {
      const request = JSON.parse(String(init?.body))
      const betas = (new Headers(init?.headers).get('anthropic-beta') ?? '').split(',').map((beta) => beta.trim())
      sent.push([request.thinking, betas.includes('thinking-binding-controls-2026-08-01')])
      return Response.json({
        id: 'msg_synthetic',
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [{ type: 'text', text: 'Atlas is ready.' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 20 },
      })
    }) as typeof fetch,
  })
  const profile = getProfile('default-fable-5.2', { models: { strong: '', fast: '', transcription: '' } })
  await generateText({
    ...resolveProfile(profile),
    model: provider(profile.model),
    maxRetries: 0,
    maxOutputTokens: 1024,
    prompt: 'Summarize this synthetic note: Atlas is ready.',
  })
  assert({
    given: 'a Fable 5.2 preset sent through the installed Anthropic adapter',
    should: 'send the setting together with the beta header the API rejects it without',
    actual: sent,
    expected: [[STALE_REASONING_SET_ASIDE, true]],
  })
})

test('default-opus-5.5-medium profile resolves to opus 5.5 at effort medium', () => {
  const resolved = aiModelByProfile('default-opus-5.5-medium')
  assert({
    given: 'the default-opus-5.5-medium profile',
    should: 'resolve to claude-opus-5',
    actual: modelId(resolved.model),
    expected: 'claude-opus-5-5',
  })
  assert({
    given: 'its effort option',
    should: 'land under providerOptions.anthropic as high',
    actual: resolved.providerOptions?.['anthropic']?.['effort'],
    expected: 'medium',
  })
  assert({
    given: 'its thinking option',
    should: 'land under providerOptions.anthropic as adaptive',
    actual: resolved.providerOptions?.['anthropic']?.['thinking'],
    expected: { type: 'adaptive' },
  })
})

test('Astra offers standard and Fast presets and saved assignments follow their replacements', () => {
  const config: SkyConfig['ai'] = { models: { strong: '', fast: '', transcription: '' } }
  const current = 'default-gpt-6.3-astra'
  const fast = 'default-gpt-6.3-astra-fast'
  const retired = [
    'default-gpt-6-astra-low',
    'default-gpt-6-astra-high',
    'default-gpt-6-astra-xhigh',
    'default-gpt-6.2-astra',
  ]
  assert({
    given: 'the shipped catalog',
    should: 'offer standard and Fast for Astra 6.3 only',
    actual: Object.keys(getAllProfiles(config)).filter((name) => name.includes('astra')),
    expected: [current, fast],
  })
  const assignments = (name: string) => {
    config.roles = { reasoning: name }
    config.taskAssignments = { 'meeting-summary': { kind: 'preset', value: name } }
    return [roleProfile('reasoning', config), taskProfile('meeting-summary', config)]
  }
  assert({
    given: 'roles and tasks saved with earlier Astra presets',
    should: 'use Fast only for a saved Fast selection',
    actual: [...retired, 'default-gpt-6.2-astra-fast'].map(assignments),
    expected: [...retired.map(() => [current, current]), [fast, fast]],
  })
  const custom = 'default-gpt-6.2-astra'
  config.profiles = { [custom]: { provider: 'ollama', model: 'sample-model' } }
  assert({
    given: 'a custom preset with a retired name',
    should: 'keep the explicit assignment',
    actual: assignments(custom),
    expected: [custom, custom],
  })
})

test('default-gpt-6.1-sol runs at high effort and takes an effort override', () => {
  const resolved = aiModelByProfile('default-gpt-6.1-sol')
  assert({
    given: 'the default-gpt-6.1-sol profile',
    should: 'resolve to gpt-6.1-sol with its 1.05M-token window',
    actual: [modelId(resolved.model), resolved.contextWindow],
    expected: ['gpt-6.1-sol', 1_050_000],
  })
  assert({
    given: 'the preset effort',
    should: 'send high reasoning effort with standard processing',
    actual: resolved.providerOptions?.['openai'],
    expected: { reasoningEffort: 'high' },
  })
  assert({
    given: 'a max effort override',
    should: 'land under providerOptions.openai',
    actual: aiModelByProfile('default-gpt-6.1-sol', { effort: 'max' }).providerOptions?.['openai'],
    expected: { reasoningEffort: 'max' },
  })
})

test('default-gpt-6.1-sol-ultrafast runs Sol on the Ultrafast tier and keeps it under an effort override', () => {
  const resolved = aiModelByProfile('default-gpt-6.1-sol-ultrafast')
  assert({
    given: 'the default-gpt-6.1-sol-ultrafast profile',
    should: 'resolve to gpt-6.1-sol with its window, high effort, and the Ultrafast tier',
    actual: [modelId(resolved.model), resolved.contextWindow, resolved.providerOptions?.['openai']],
    expected: ['gpt-6.1-sol', 1_050_000, { reasoningEffort: 'high', serviceTier: 'ultrafast' }],
  })
  assert({
    given: 'a low effort override',
    should: 'change only the effort',
    actual: aiModelByProfile('default-gpt-6.1-sol-ultrafast', { effort: 'low' }).providerOptions?.['openai'],
    expected: { reasoningEffort: 'low', serviceTier: 'ultrafast' },
  })
  const customized: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    profiles: {
      'default-gpt-6.1-sol-ultrafast': {
        provider: 'openai',
        model: 'gpt-6.1-sol',
        options: { reasoningEffort: 'low', serviceTier: 'ultrafast' },
      },
    },
  }
  assert({
    given: 'the shipped label, and the same preset customized in Settings',
    should: 'name it Ultrafast in both',
    actual: [
      getProfile('default-gpt-6.1-sol-ultrafast').label,
      getProfile('default-gpt-6.1-sol-ultrafast', customized).label,
    ],
    expected: ['GPT 6.1 Sol (Ultrafast)', 'GPT 6.1 Sol (Ultrafast)'],
  })
  assert({
    given: 'the chat role',
    should: 'open a chat on the Ultrafast tier',
    actual: aiModel('chat').providerOptions?.['openai'],
    expected: { reasoningEffort: 'high', serviceTier: 'ultrafast' },
  })
})

for (const [name, model, tier] of [
  ['default-gpt-6.3-astra', 'gpt-6.3-astra', undefined],
  ['default-gpt-6.3-astra-fast', 'gpt-6.3-astra', 'fast'],
  ['default-gpt-6.2-sol', 'gpt-6.2-sol', undefined],
  ['default-gpt-6.2-sol-ultrafast', 'gpt-6.2-sol', 'ultrafast'],
] as const) {
  test(`${name} keeps its service tier when overriding effort`, () => {
    const profile = getProfile(name, { models: { strong: '', fast: '', transcription: '' } })
    const resolved = resolveProfile(profile)
    const overridden = resolveProfile(profile, { effort: 'max' })
    const tierOptions = tier === undefined ? {} : { serviceTier: tier }
    assert({
      given: `${name} at its preset effort and with a max override`,
      should: 'resolve the correct model and context window and apply effort without changing the tier',
      actual: [
        modelId(resolved.model),
        resolved.contextWindow,
        resolved.providerOptions?.['openai'],
        overridden.providerOptions?.['openai'],
      ],
      expected: [
        model,
        1_050_000,
        { reasoningEffort: 'high', ...tierOptions },
        { reasoningEffort: 'max', ...tierOptions },
      ],
    })
  })
}

test('default-gemini-4-neon routes google thinkingConfig and applies supported effort overrides', () => {
  const resolved = aiModelByProfile('default-gemini-4-neon')
  const xhigh = aiModelByProfile('default-gemini-4-neon', { effort: 'xhigh', temperature: 0 })
  let maxRejected = false
  try {
    aiModelByProfile('default-gemini-4-neon', { effort: 'max' })
  } catch {
    maxRejected = true
  }
  assert({
    given: 'the default-gemini-4-neon profile at default high, overridden to xhigh, and asked for unsupported max',
    should: 'resolve gemini-4-neon under providerOptions.google, drop sampling overrides, and reject max',
    actual: [
      modelId(resolved.model),
      resolved.contextWindow,
      resolved.providerOptions?.['google'],
      xhigh.providerOptions?.['google'],
      xhigh.temperature,
      maxRejected,
    ],
    expected: [
      'gemini-4-neon',
      1_048_576,
      { thinkingConfig: { thinkingLevel: 'high' } },
      { thinkingConfig: { thinkingLevel: 'xhigh' } },
      undefined,
      true,
    ],
  })
})

test('default-subq-savant-1.4 routes openai reasoningEffort, drops sampling overrides, and validates supported efforts', () => {
  const resolved = aiModelByProfile('default-subq-savant-1.4')
  const max = aiModelByProfile('default-subq-savant-1.4', { effort: 'max', temperature: 0 })
  let mediumRejected = false
  try {
    aiModelByProfile('default-subq-savant-1.4', { effort: 'medium' })
  } catch {
    mediumRejected = true
  }
  assert({
    given: 'the default-subq-savant-1.4 profile at default high, overridden to max, and asked for unsupported medium',
    should: 'resolve subq-savant-1.4 with a 4M window under providerOptions.openai, drop sampling, and reject medium',
    actual: [
      modelId(resolved.model),
      resolved.contextWindow,
      resolved.providerOptions?.['openai'],
      max.providerOptions?.['openai'],
      max.temperature,
      mediumRejected,
    ],
    expected: ['subq-savant-1.4', 4_000_000, { reasoningEffort: 'high' }, { reasoningEffort: 'max' }, undefined, true],
  })
})

test('aiModelByProfile resolves by name and rejects unknown names', () => {
  assert({
    given: 'a known profile name',
    should: 'resolve its model',
    actual: modelId(aiModelByProfile('default-haiku-5.5').model),
    expected: 'claude-haiku-5-5',
  })

  let threw = false
  try {
    aiModelByProfile('does-not-exist')
  } catch {
    threw = true
  }
  assert({
    given: 'an unknown profile name',
    should: 'throw',
    actual: threw,
    expected: true,
  })
})
