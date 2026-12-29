import { generateText, Output } from 'ai'
import { z } from 'zod'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { withResponseOptions } from '#shared/ai/responseOptions.ts'
import { reportWriterModel, writerModel } from './model.ts'
import { MAX_WRITING_CHARS, WritingVoiceError, type WriterModel, type WrittenText } from './types.ts'

const schema = z.object({ draft: z.string().min(1).max(MAX_WRITING_CHARS) })

export async function generateDraft(
  selected: ResolvedModel,
  prompt: { instructions: string; prompt: string },
  abortSignal?: AbortSignal,
): Promise<WrittenText> {
  let agentModel = writerModel(selected)
  reportWriterModel(agentModel)
  const output = Output.object({ schema })
  const { model } = selected
  if (typeof model === 'string' || !/^(gemini|google)(\.|$)/.test(model.provider)) {
    const result = await generateText({ ...selected, ...prompt, abortSignal, output })
    return { ...result.output, agentModel }
  }

  // Keep the schema on the wire and wait for a complete response before validating or saving a draft.
  const collect = { ...Output.text(), responseFormat: output.responseFormat }
  abortSignal?.throwIfAborted()
  const result = await withResponseOptions(
    {
      contextWindow: selected.contextWindow,
      retryAtLowerEffort(effort) {
        agentModel = { ...agentModel, effort }
        reportWriterModel(agentModel)
      },
    },
    () => generateText({ ...selected, ...prompt, abortSignal, output: collect }),
  )
  abortSignal?.throwIfAborted()
  const { finishReason, response, usage } = result
  if (finishReason === 'length')
    throw new WritingVoiceError(
      'Gemini reached its output limit before Ghostwriter could finish the draft. Try a lower reasoning effort or a shorter request.',
      503,
    )
  if (finishReason === 'content-filter')
    throw new WritingVoiceError('Gemini declined to write this draft. Review the request before trying again.')
  if (finishReason !== 'stop' || !result.text.trim())
    throw new WritingVoiceError('Gemini stopped without completing the draft. Try drafting again.', 503)
  const { draft } = await output.parseCompleteOutput({ text: result.text }, { finishReason, response, usage })
  return { draft, agentModel }
}
