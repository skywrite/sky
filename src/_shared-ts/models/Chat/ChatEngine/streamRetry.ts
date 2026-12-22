import { setTimeout as delay } from 'node:timers/promises'
import type { LanguageModelV4StreamPart, LanguageModelV4StreamResult } from '@ai-sdk/provider'
import { APICallError, RetryError, type LanguageModelMiddleware } from 'ai'
import { NoAnswerError } from '#shared/ai/llm/idleGuardFetch.ts'

/** The providers classify overloads and server errors; quota/auth/input errors must not be guessed retryable. */
function retryable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'isRetryable' in error && error.isRetryable === true
}

/**
 * A failure whose retries are used up here. The SDK also retries a stream that fails before any output, under its
 * own `maxRetries`, so an error still marked retryable would send the request three times for each attempt made here.
 */
function final(error: unknown): unknown {
  if (!retryable(error)) return error
  const given = error as object
  return Object.create(Object.getPrototypeOf(given), {
    ...Object.getOwnPropertyDescriptors(given),
    isRetryable: { value: false, enumerable: true },
    temporary: { value: true },
  })
}

/** What a Mac reports while its network is away, for example right after it wakes up. The SDK knows refused and
 * dropped connections as temporary, but none of these. */
const offline = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETDOWN',
  'ENETUNREACH',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
  'ECONNABORTED',
])

/** A lost connection, an answer that broke off or a provider without room: the same request can succeed later. */
export function temporary(error: unknown): boolean {
  if (RetryError.isInstance(error)) return temporary(error.lastError)
  const { code, temporary: marked } = (error ?? {}) as { code?: string; temporary?: true }
  return retryable(error) || error instanceof NoAnswerError || marked === true || offline.has(code ?? '')
}

/**
 * Whether this turn has already waited as long as it should. Three requests without any answer took minutes. And a
 * provider answers 429 to a request that came too soon and to an account that has run out: the SDK waits as long as
 * the provider asks, and more waiting would only hide an empty account.
 */
export function waitedEnough(error: unknown): boolean {
  const cause = RetryError.isInstance(error) ? error.lastError : error
  return cause instanceof NoAnswerError || (APICallError.isInstance(cause) && cause.statusCode === 429)
}

function prelude(part: LanguageModelV4StreamPart): boolean {
  return (
    part.type === 'stream-start' ||
    part.type === 'ping' ||
    part.type === 'response-metadata' ||
    part.type === 'reasoning-start' ||
    part.type === 'reasoning-delta' ||
    part.type === 'reasoning-end'
  )
}

/** Return the inspected prefix and then continue streaming, including live tool arguments. */
function replayPrefix(
  prefix: LanguageModelV4StreamPart[],
  reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart>,
  done: boolean,
): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream({
    start(controller) {
      for (const part of prefix) controller.enqueue(part)
      if (done) {
        reader.releaseLock()
        controller.close()
      }
    },
    async pull(controller) {
      try {
        const next = await reader.read()
        if (next.done) {
          reader.releaseLock()
          controller.close()
        } else controller.enqueue(next.value)
      } catch (error) {
        reader.releaseLock()
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        reader.releaseLock()
      }
    },
  })
}

/**
 * Retry only this model request, before text or tool activity escapes it.
 * SDK streamRetries also replays steps with partial text or provider-run tools.
 * Holding just metadata/reasoning keeps those effects out of our retry window
 * and preserves incremental tool progress once a request produces output.
 */
export function streamRetryMiddleware({
  maxRetries = 2,
  wait = (ms, signal) => delay(ms, undefined, { signal }),
}: {
  maxRetries?: number
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
} = {}): LanguageModelMiddleware {
  return {
    async wrapStream({ doStream, params }) {
      // Opening failures retain the SDK's normal HTTP retry policy.
      let result = await doStream()
      for (let attempt = 0; ; attempt++) {
        const reader = result.stream.getReader()
        const prefix: LanguageModelV4StreamPart[] = []
        let failure: unknown
        try {
          while (true) {
            params.abortSignal?.throwIfAborted()
            const next = await reader.read()
            if (next.done) return { ...result, stream: replayPrefix(prefix, reader, true) }
            if (next.value.type === 'error' && attempt < maxRetries && retryable(next.value.error)) {
              failure = next.value.error
              break
            }
            prefix.push(next.value.type === 'error' ? { ...next.value, error: final(next.value.error) } : next.value)
            if (!prelude(next.value)) return { ...result, stream: replayPrefix(prefix, reader, false) }
          }
        } catch (error) {
          await reader.cancel(error).catch(() => {})
          reader.releaseLock()
          throw error
        }
        await reader.cancel(failure).catch(() => {})
        reader.releaseLock()
        await wait(1000 * 2 ** attempt, params.abortSignal)
        params.abortSignal?.throwIfAborted()
        try {
          result = await doStream()
        } catch (error) {
          // Do not re-enter the outer HTTP retry loop and reset this request's
          // attempt limit if reopening the stream fails.
          return {
            ...result,
            stream: new ReadableStream<LanguageModelV4StreamPart>({
              start(controller) {
                controller.enqueue({ type: 'error', error: final(error) })
                controller.close()
              },
            }),
          } satisfies LanguageModelV4StreamResult
        }
      }
    },
  }
}
