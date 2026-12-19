import { streamText } from 'ai'
import { geminiContinuation } from '#shared/ai/geminiContinuation.ts'
import { aiModel, type ResolvedModel } from '#shared/ai/models.ts'

interface TranscriptTextOptions {
  prompt: string
  signal?: AbortSignal
  onText?: (delta: string) => void
  onContinue?: () => void
  model?: ResolvedModel
}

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
      const next = geminiContinuation(request, token, await stream.totalUsage)
      if (next) {
        request = next
        onContinue?.()
        continue
      }
      throw new Error('The model reached its output limit. Try a lower reasoning effort or a shorter transcript.')
    }
    if (reason === 'content-filter') throw new Error('The model declined to process this transcript.')
    if (reason !== 'stop') throw new Error(`The model response ended early (${reason}). Retry this step.`)
    if (!text.trim()) throw new Error('The model finished without returning text. Retry this step.')
    return text
  }
}
