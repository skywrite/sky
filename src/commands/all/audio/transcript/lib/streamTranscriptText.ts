import { streamText } from 'ai'
import { aiModel, type ResolvedModel } from '#shared/ai/models.ts'

interface TranscriptTextOptions {
  prompt: string
  signal?: AbortSignal
  onText?: (delta: string) => void
  onContinue?: () => void
  model?: ResolvedModel
}

/** A Gemini stream can spend its entire first 64K tokens thinking. Allow one more 64K of output on continuation. */
const GEMINI_STREAM_TOKENS = 65_536

/** Only a complete answer may become a transcript checkpoint. */
export async function streamTranscriptText({
  prompt,
  signal,
  onText,
  onContinue,
  model = aiModel('reasoning'),
}: TranscriptTextOptions): Promise<string> {
  const timeout = AbortSignal.timeout(20 * 60_000)
  const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let request = model
  let text = ''
  for (;;) {
    abortSignal.throwIfAborted()
    const stream = streamText({
      ...request,
      prompt,
      abortSignal,
      // The full stream below carries the provider's original error to the command's error log.
      onError: () => {},
    })
    for await (const part of stream.fullStream) {
      if (part.type === 'error') throw part.error
      if (part.type === 'text-delta') {
        text += part.text
        onText?.(part.text)
      }
    }
    abortSignal.throwIfAborted()
    const reason = await stream.finishReason
    if (reason === 'length') {
      const token = (await stream.providerMetadata)?.google?.continuationToken
      if (typeof token === 'string' && token && request.maxOutputTokens === undefined) {
        const usage = await stream.totalUsage
        const used = usage.outputTokens ?? GEMINI_STREAM_TOKENS
        const remainingWindow = (model.contextWindow ?? Infinity) - (usage.inputTokens ?? 0)
        const maxOutputTokens = Math.min(used + GEMINI_STREAM_TOKENS, remainingWindow)
        if (maxOutputTokens > used) {
          // Google resumes the same prompt and returns only the new text. Its budget is cumulative.
          request = {
            ...model,
            maxOutputTokens,
            providerOptions: {
              ...model.providerOptions,
              google: { ...model.providerOptions?.google, continuationToken: token },
            },
          }
          onContinue?.()
          continue
        }
      }
      throw new Error('The model reached its output limit. Try a lower reasoning effort or a shorter transcript.')
    }
    if (reason === 'content-filter') throw new Error('The model declined to process this transcript.')
    if (reason !== 'stop') throw new Error(`The model response ended early (${reason}). Retry this step.`)
    if (!text.trim()) throw new Error('The model finished without returning text. Retry this step.')
    return text
  }
}
