import { spyOn } from 'bun:test'
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { draftWorkstream } from './ai.ts'

function completion(
  text: string,
  finishReason: 'stop' | 'length' | 'content-filter' = 'stop',
): LanguageModelV4GenerateResult {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: finishReason, raw: finishReason },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  }
}

async function withMockModels(run: (resolved: ReturnType<typeof spyOn>) => Promise<void>): Promise<void> {
  const selected = spyOn(models, 'getProfile').mockReturnValue({ provider: 'openai', model: 'test-model' })
  const resolved = spyOn(models, 'resolveProfile')
  try {
    await run(resolved)
  } finally {
    resolved.mockRestore()
    selected.mockRestore()
  }
}

test('initial capture rejects invalid model output before returning a proposal', async () => {
  await withMockModels(async (resolved) => {
    const invalidDraft = {
      title: 'Prepare the Atlas pilot',
      outcome: '',
      understanding: 'The owner wants a clear starting point.',
      unknowns: ['Which customers should participate?'],
      activities: [],
      decisions: [],
      relationships: [],
      suggestions: [],
      subworkstreams: [],
    }
    resolved.mockReturnValue({
      model: new MockLanguageModelV4({ doGenerate: completion(JSON.stringify(invalidDraft)) }),
    })
    const error = await draftWorkstream({ objective: 'Prepare the Atlas pilot.' }).then(
      () => null,
      (failure: unknown) => failure,
    )
    assert({
      given: 'a fast model response whose outcome is missing',
      should: 'retain local schema validation instead of accepting an unusable proposal',
      actual: error instanceof Error && error.name === 'ZodError',
      expected: true,
    })
  })
})
