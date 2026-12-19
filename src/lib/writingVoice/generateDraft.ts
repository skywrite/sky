import { generateText, Output, type JSONValue } from 'ai'
import { z } from 'zod'
import { geminiContinuation } from '#shared/ai/geminiContinuation.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { effortLevels, optionsWithEffort } from '#universal/ai/effort.ts'
import { reportWriterModel, writerModel } from './model.ts'
import { MAX_WRITING_CHARS, WritingVoiceError, type WriterModel, type WrittenText } from './types.ts'

const schema = z.object({ draft: z.string().min(1).max(MAX_WRITING_CHARS) })

/** Without a continuation token, a fresh attempt can spend less of the same budget thinking. */
function lowerEffort(selected: ResolvedModel, writer: WriterModel): ResolvedModel | undefined {
  const options = selected.providerOptions?.google
  const thinking = options?.thinkingConfig
  if (!writer.effort || (thinking && typeof thinking === 'object' && 'thinkingBudget' in thinking)) return
  const profile = { provider: 'gemini', model: writer.model, options }
  const levels = effortLevels(profile)
  const next = levels[levels.indexOf(writer.effort) - 1]
  if (!next) return
  const google = optionsWithEffort(profile, next) as Record<string, JSONValue>
  return { ...selected, providerOptions: { ...selected.providerOptions, google } }
}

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

  // Keep the native JSON schema on the wire. Parsing a truncated string throws before
  // generateText returns the continuation token, and a thought-only reply has no .output.
  const collect = { ...Output.text(), responseFormat: output.responseFormat }
  const read = async (request: ResolvedModel) => {
    abortSignal?.throwIfAborted()
    const result = await generateText({ ...request, ...prompt, abortSignal, output: collect })
    abortSignal?.throwIfAborted()
    return result
  }
  let result = await read(selected)
  let prefix = ''
  if (result.finishReason === 'length' && selected.maxOutputTokens === undefined) {
    const token = result.providerMetadata?.google?.continuationToken
    const resume = geminiContinuation(selected, token, result.usage)
    if (resume) {
      prefix = result.text
      result = await read(resume)
    } else if (!token) {
      const retry = lowerEffort(selected, agentModel)
      if (retry) {
        agentModel = writerModel(retry)
        reportWriterModel(agentModel)
        result = await read(retry)
      }
    }
  }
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
  const { draft } = await output.parseCompleteOutput({ text: prefix + result.text }, { finishReason, response, usage })
  return { draft, agentModel }
}
