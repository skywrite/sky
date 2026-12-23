import { generateText } from 'ai'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { prettyModel } from '#universal/ai/modelName.ts'
import { getProfile, PROFILES, roleProfile, taskProfile } from '../models.ts'
import { createOpenRouter, OPENROUTER_CHAT } from './openrouterProvider.ts'

const name = 'default-openrouter-deepseek-v4.1-flash-1214'
const model = 'deepseek/deepseek-v4.1-flash-1214'

test('OpenRouter lists only Flash and keeps earlier saved choices usable', () => {
  const choices = Object.entries(PROFILES).filter(([, profile]) => profile.provider === 'openrouter')
  const old = [
    'default-openrouter-qwen3-coder-next',
    'default-openrouter-gpt-oss-120b',
    'default-openrouter-deepseek-v3.2',
    'default-openrouter-kimi-k2.5',
  ]
  assert({
    given: 'the built-in presets and a previously assigned OpenRouter task',
    should: 'show the model name once and route the old assignments to the pinned release',
    actual: [
      choices.map(([key, preset]) => [key, preset.label, preset.model, preset.contextWindow]),
      prettyModel(model),
      old.map((value) =>
        taskProfile('agent-coding', {
          models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
          taskAssignments: { 'agent-coding': { kind: 'preset', value } },
        }),
      ),
    ],
    expected: [[[name, 'DeepSeek V4.1 Flash 1214', model, 1_048_576]], 'DeepSeek V4.1 Flash 1214', old.map(() => name)],
  })
})

test('The agent coding model follows Reasoning until pinned and resets with the next mission', async () => {
  const config = {
    models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
    roles: { reasoning: 'default-opus-5.6' },
    taskAssignments: { 'agent-coding': { kind: 'preset' as const, value: name } },
  }
  const saved = taskProfile('agent-coding', config)
  const calls: unknown[] = []
  const network = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init)
    calls.push([request.url, request.headers.get('authorization'), (await request.json()).model])
    return Response.json({
      id: 'sample',
      object: 'chat.completion',
      created: 0,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 6, completion_tokens: 1, total_tokens: 7 },
    })
  }) as typeof fetch
  const provider = createOpenRouter(new TestSecretsProvider({ 'openrouter/main': createSecret('test-only') }), network)
  const result = await generateText({
    model: provider.chat(getProfile(saved, config).model),
    prompt: 'Say hello.',
    maxRetries: 0,
  })
  assert({
    given: 'a task override and a saved OpenRouter key',
    should: 'use the chat endpoint and leave Reasoning intact after pinning or reset',
    actual: [
      saved,
      roleProfile('reasoning', config),
      taskProfile('agent-coding', { ...config, taskAssignments: {} }),
      calls,
      result.text,
    ],
    expected: [name, 'default-opus-5.6', 'default-opus-5.6', [[OPENROUTER_CHAT, 'Bearer test-only', model]], 'Hello'],
  })
})
