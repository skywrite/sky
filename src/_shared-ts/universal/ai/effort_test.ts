import { assert, test } from '#test'
import {
  EFFORTS,
  effectiveEffort,
  effortLevels,
  hasCustomEffort,
  modelDefaultEffort,
  optionsWithEffort,
  optionsWithoutEffort,
  presetEffort,
  validateEffort,
} from './effort.ts'

// Opus 5.5 joined the catalog on 2026-09-22; an unlisted model advertises
// only its preset's own level, which made `--ai-effort low` fail on it.
test('effort levels and defaults for Opus 5.6 and Sonnet 5.6', () => {
  const models = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-sonnet-5-6-20261215']
  const profiles = models.map((model) => ({ provider: 'anthropic', model }))
  assert({
    given: 'both 5.6 models and a dated snapshot, with no preset effort',
    should: 'advertise every level and default to medium, where Sonnet 5.5 defaulted to high',
    actual: [profiles.map(effortLevels), profiles.map(modelDefaultEffort)],
    expected: [models.map(() => EFFORTS), models.map(() => 'medium')],
  })
})

test('effort levels for Opus 5.5', () => {
  const profile = {
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    options: { effort: 'xhigh', thinking: { type: 'adaptive' } },
  }
  assert({
    given: 'the Opus 5.5 model',
    should: 'advertise every effort level, as Opus 5 did',
    actual: effortLevels(profile),
    expected: EFFORTS,
  })
  assert({
    given: 'the Sonnet 5.5 model with no preset effort',
    should: 'advertise every effort level, as Sonnet 5 does',
    actual: effortLevels({ provider: 'anthropic', model: 'claude-sonnet-5-5' }),
    expected: EFFORTS,
  })
  let rejected: string | undefined
  try {
    validateEffort(profile, 'low')
  } catch (error) {
    rejected = (error as Error).message
  }
  assert({
    given: 'a low override on that model',
    should: 'validate',
    actual: rejected,
    expected: undefined,
  })
})

// Haiku 5.5 is the first Haiku with effort; the shipped preset turns thinking off,
// where the API stops at high.
test('effort levels for Haiku 5.5', () => {
  const preset = {
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    options: { effort: 'low', thinking: { type: 'disabled' } },
  }
  assert({
    given: 'the Haiku 5.5 model with no preset options, and the shipped thinking-off preset',
    should: 'advertise every level with thinking on, and up to high with it off',
    actual: [effortLevels({ provider: 'anthropic', model: 'claude-haiku-5-5' }), effortLevels(preset)],
    expected: [EFFORTS, ['low', 'medium', 'high']],
  })
  const rejections = (['high', 'xhigh'] as const).map((value) => {
    try {
      validateEffort(preset, value)
      return undefined
    } catch (error) {
      return (error as Error).message
    }
  })
  assert({
    given: 'high and xhigh overrides on the thinking-off preset',
    should: 'accept high, and explain that xhigh needs thinking',
    actual: rejections,
    expected: [undefined, 'Enable thinking before choosing X-high or Max effort.'],
  })
  assert({
    given: 'the Haiku 5.5 model and a dated snapshot',
    should: 'resolve the API default of medium',
    actual: [
      modelDefaultEffort({ provider: 'anthropic', model: 'claude-haiku-5-5' }),
      modelDefaultEffort({ provider: 'anthropic', model: 'claude-haiku-5-5-20261001' }),
    ],
    expected: ['medium', 'medium'],
  })
})

test('Fable 5.2 supports all effort levels with high as its API default', () => {
  for (const model of ['claude-fable-5-2', 'claude-fable-5-2-20261109']) {
    const profile = { provider: 'anthropic', model, options: { thinking: { type: 'adaptive' } } }
    assert({
      given: 'Fable 5.2 or a dated snapshot with no explicit effort',
      should: 'offer all five effort overrides and inherit high by default',
      actual: [
        effortLevels(profile),
        modelDefaultEffort(profile),
        EFFORTS.map((effort) => optionsWithEffort(profile, effort)),
      ],
      expected: [EFFORTS, 'high', EFFORTS.map((effort) => ({ thinking: { type: 'adaptive' }, effort }))],
    })
  }
})

test('effort levels for GPT-6 Sol and Astra models', () => {
  for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra']) {
    assert({
      given: `${model} with no preset effort`,
      should: 'advertise effort levels from low through max',
      actual: effortLevels({ provider: 'openai', model }),
      expected: EFFORTS,
    })
  }
})

test('inherited effort resolves the known API default without setting preset options', () => {
  const sol = { provider: 'openai', model: 'gpt-6.1-sol' }
  const sonnet = { provider: 'anthropic', model: 'claude-sonnet-5-5' }
  assert({
    given: 'Sol 6.1 and Sonnet 5.5 presets without explicit effort',
    should: 'display Medium and High while keeping the presets on API defaults',
    actual: [effectiveEffort(sol), effectiveEffort(sonnet), presetEffort(sol), presetEffort(sonnet)],
    expected: ['medium', 'high', null, null],
  })
  assert({
    given: 'supported Claude models and dated snapshots',
    should: 'use each model family’s API default',
    actual: [
      modelDefaultEffort({ provider: 'anthropic', model: 'claude-opus-5-5-20260922' }),
      modelDefaultEffort({ provider: 'anthropic', model: 'claude-fable-5-2' }),
      modelDefaultEffort({ provider: 'anthropic', model: 'claude-sonnet-5-5-20260928' }),
      modelDefaultEffort({ provider: 'openai', model: 'gpt-6.1-sol-20260929' }),
    ],
    expected: ['medium', 'high', 'high', 'medium'],
  })
})

test('explicit effort wins and clearing it restores the model default', () => {
  const profile = {
    provider: 'openai',
    model: 'gpt-6.1-sol',
    options: { reasoningEffort: 'max', serviceTier: 'priority' },
  }
  const cleared = optionsWithEffort(profile, null)
  assert({
    given: 'a Max preset reset to the model default',
    should: 'restore Medium, retain other options, and leave the original preset intact',
    actual: [effectiveEffort(profile), effectiveEffort({ ...profile, options: cleared }), cleared, profile.options],
    expected: ['max', 'medium', { serviceTier: 'priority' }, { reasoningEffort: 'max', serviceTier: 'priority' }],
  })
  assert({
    given: 'unfamiliar models, unsupported providers, and explicit provider-specific effort',
    should: 'avoid inventing a default or replacing an unfamiliar explicit value',
    actual: [
      effectiveEffort({ provider: 'anthropic', model: 'sample-model' }),
      effectiveEffort({ provider: 'lm-studio', model: 'gpt-6.1-sol' }),
      effectiveEffort({ provider: 'openai', model: 'gpt-6.1-sol', options: { reasoningEffort: 'none' } }),
      effectiveEffort({ provider: 'anthropic', model: 'claude-sonnet-5-5', options: { effort: 'custom' } }),
      effectiveEffort({ provider: 'anthropic', model: 'sample-model', options: { effort: 'low' } }),
    ],
    expected: [null, null, null, null, 'low'],
  })
})

test('Gemini 4 models map effort to thinkingConfig.thinkingLevel and preserve sibling options', () => {
  const neon = {
    provider: 'gemini',
    model: 'gemini-4-neon',
    options: { thinkingConfig: { thinkingLevel: 'high', includeThoughts: true }, serviceTier: 'standard' },
  }
  const carbon = { provider: 'gemini', model: 'gemini-4-carbon' }
  const minimal = {
    provider: 'gemini',
    model: 'gemini-4-neon',
    options: { thinkingConfig: { thinkingLevel: 'minimal' } },
  }
  let neonMaxRejected = false
  try {
    validateEffort(neon, 'max')
  } catch {
    neonMaxRejected = true
  }
  let carbonXhighRejected = false
  try {
    validateEffort(carbon, 'xhigh')
  } catch {
    carbonXhighRejected = true
  }
  assert({
    given: 'Gemini 4 Neon and Carbon presets',
    should: 'expose supported thinking levels, default to high, and update thinkingConfig without clobbering siblings',
    actual: [
      effortLevels(neon),
      effortLevels(carbon),
      modelDefaultEffort(neon),
      presetEffort(neon),
      effectiveEffort(carbon),
      optionsWithEffort(neon, 'xhigh'),
      optionsWithEffort(neon, null),
      optionsWithoutEffort({
        provider: 'gemini',
        model: 'gemini-4-neon',
        options: { thinkingConfig: { thinkingLevel: 'high' } },
      }),
      hasCustomEffort(minimal),
      neonMaxRejected,
      carbonXhighRejected,
    ],
    expected: [
      ['low', 'medium', 'high', 'xhigh'],
      ['low', 'medium', 'high'],
      'high',
      'high',
      'high',
      { thinkingConfig: { includeThoughts: true, thinkingLevel: 'xhigh' }, serviceTier: 'standard' },
      { thinkingConfig: { includeThoughts: true }, serviceTier: 'standard' },
      {},
      true,
      true,
      true,
    ],
  })
})

test('SubQ Savant exposes low, high, and max effort with high as its API default', () => {
  for (const model of ['subq-savant-1.4', 'subq-savant-1.5']) {
    const savant = { provider: 'subq', model }
    const rejections = (['medium', 'xhigh'] as const).map((level) => {
      try {
        validateEffort(savant, level)
        return false
      } catch {
        return true
      }
    })
    assert({
      given: `${model} without explicit effort, overridden to max, and tested against unsupported levels`,
      should: 'offer low, high, and max, default to high, write reasoningEffort, and reject medium and xhigh',
      actual: [
        effortLevels(savant),
        modelDefaultEffort(savant),
        effectiveEffort(savant),
        optionsWithEffort(savant, 'low'),
        optionsWithEffort(savant, 'max'),
        rejections,
      ],
      expected: [
        ['low', 'high', 'max'],
        'high',
        'high',
        { reasoningEffort: 'low' },
        { reasoningEffort: 'max' },
        [true, true],
      ],
    })
  }
})

test('xAI Grok 4.5–4.7 and 4.3 expose low through xhigh effort and reject max', () => {
  for (const model of ['grok-4.5', 'grok-4.6', 'grok-4.7']) {
    const profile = { provider: 'xai', model }
    let maxRejected = false
    try {
      validateEffort(profile, 'max')
    } catch {
      maxRejected = true
    }
    assert({
      given: `${model} without explicit effort`,
      should: 'offer low through xhigh, default to high, write reasoningEffort, and reject max',
      actual: [
        effortLevels(profile),
        modelDefaultEffort(profile),
        effectiveEffort(profile),
        optionsWithEffort(profile, 'xhigh'),
        maxRejected,
      ],
      expected: [['low', 'medium', 'high', 'xhigh'], 'high', 'high', { reasoningEffort: 'xhigh' }, true],
    })
  }
  const grok43 = { provider: 'xai', model: 'grok-4.3' }
  assert({
    given: 'grok-4.3 and grok-4.20-0309-non-reasoning',
    should: 'offer low through xhigh for grok-4.3 without guessing a default, and no levels for non-reasoning 4.20',
    actual: [
      effortLevels(grok43),
      modelDefaultEffort(grok43),
      effortLevels({ provider: 'xai', model: 'grok-4.20-0309-non-reasoning' }),
    ],
    expected: [['low', 'medium', 'high', 'xhigh'], null, []],
  })
})
