/**
 * Keep a Gemini request's connection busy while the model thinks.
 *
 * Gemini sends nothing while it thinks: a plain request stays silent until the
 * whole reply is ready, and a streamed one until the reply's first word. A
 * network that drops a connection after a minute without data (some VPNs and
 * firewalls do) then cuts every long request at that minute, and each retry
 * with it.
 *
 * So a request that will think goes out streamed, with thought summaries on.
 * The summaries arrive every few seconds and are all the traffic the
 * connection needs. The caller still gets what it asked for: a plain request
 * gets one whole reply, a streamed request its stream, and neither sees a
 * summary it did not ask for.
 * See ../docs/2026-12-12-neon-goes-quiet-while-it-thinks.md.
 *
 * The AI SDK and Pi both use this transport. Decode responses here so geminiResponse can
 * finish a truncated generation before either SDK validates the result or dispatches a tool.
 */

import { APICallError } from 'ai'
import { requiresGeminiReasoning } from '#universal/ai/effort.ts'
import { geminiResponse, type GeminiLimits, type GeminiRequest, type GeminiUsage } from '../geminiContinuation.ts'
import { asJson, dataOf, EVENT_END } from './serverSentEvents.ts'

type Part = Record<string, unknown>

interface Candidate {
  finishReason?: string
  continuationToken?: string
  index?: number
  content?: { role?: string; parts?: Part[] }
  [field: string]: unknown
}

/** One event of a streamed reply, or a whole plain reply: the two share a shape. */
export interface GeminiReply {
  usageMetadata?: GeminiUsage
  candidates?: Candidate[]
  error?: { code?: unknown }
  promptFeedback?: { blockReason?: string }
  [field: string]: unknown
}

const CALL = /^(.*\/models\/([^/:]+)):(generateContent|streamGenerateContent)$/

/** Whether a request thinks before it answers: it asks to, or its model always does. */
export function thinksFirst(model: string, generationConfig: GeminiRequest['generationConfig']): boolean {
  const thinking = generationConfig?.thinkingConfig
  if (typeof thinking?.thinkingBudget === 'number') return thinking.thinkingBudget !== 0
  if (thinking?.thinkingLevel !== undefined) return true
  return requiresGeminiReasoning({ provider: 'gemini', model })
}

/** A thought summary is only for reading. A signed part is not one: the model wants its signature back. */
const isSummary = (part: Part) => part.thought === true && !part.thoughtSignature

/** A reply, or one event of one, without its thought summaries. */
export function withoutThoughts(reply: GeminiReply): GeminiReply {
  if (!reply.candidates?.some((candidate) => candidate.content?.parts?.some(isSummary))) return reply
  return {
    ...reply,
    candidates: reply.candidates.map((candidate) =>
      candidate.content?.parts
        ? {
            ...candidate,
            content: { ...candidate.content, parts: candidate.content.parts.filter((part) => !isSummary(part)) },
          }
        : candidate,
    ),
  }
}

const TEXT_FIELDS = new Set(['text', 'thought', 'thoughtSignature'])
const isText = (part: Part) => typeof part.text === 'string' && Object.keys(part).every((key) => TEXT_FIELDS.has(key))

/**
 * A reply's parts as a plain request carries them: text that arrived in pieces is one part, under the last
 * signature it came with, and the empty piece a stream ends on is gone.
 */
function joined(parts: Part[]): Part[] {
  const out: Part[] = []
  for (const part of parts) {
    const last = out.at(-1)
    if (last && isText(last) && isText(part) && (last.thought === true) === (part.thought === true)) {
      out[out.length - 1] = {
        ...last,
        text: `${last.text as string}${part.text as string}`,
        ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
      }
    } else out.push(part)
  }
  return out.filter((part) => !(isText(part) && part.text === '' && !part.thoughtSignature))
}

/** The events of a streamed reply as the one reply a plain request would have got. */
export function wholeReply(events: GeminiReply[]): GeminiReply {
  const reply: GeminiReply = {}
  const candidates = new Map<number, Candidate>()
  for (const { candidates: latest, ...rest } of events) {
    // What a later event says of the reply (its usage, its end) replaces what an earlier one said.
    Object.assign(reply, rest)
    for (const [position, candidate] of (latest ?? []).entries()) {
      const index = typeof candidate.index === 'number' ? candidate.index : position
      const earlier = candidates.get(index)
      const parts = [...(earlier?.content?.parts ?? []), ...(candidate.content?.parts ?? [])]
      const content =
        earlier?.content || candidate.content ? { ...earlier?.content, ...candidate.content, parts } : null
      candidates.set(index, { ...earlier, ...candidate, ...(content ? { content } : {}) })
    }
  }
  if (candidates.size > 0)
    reply.candidates = [...candidates.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, candidate]) =>
        candidate.content
          ? { ...candidate, content: { ...candidate.content, parts: joined(candidate.content.parts ?? []) } }
          : candidate,
      )
  return reply
}

/** Consume whole events across chunk boundaries. A malformed stream must never trigger a second request. */
async function* events(response: Response): AsyncGenerator<GeminiReply> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    yield (await response.json()) as GeminiReply
    return
  }
  let pending = ''
  for await (const text of response.body!.pipeThrough(new TextDecoderStream())) {
    pending += text
    for (let end = EVENT_END.exec(pending); end; end = EVENT_END.exec(pending)) {
      const data = dataOf(pending.slice(0, end.index))
      pending = pending.slice(end.index + end[0].length)
      if (data && data !== '[DONE]') yield JSON.parse(data) as GeminiReply
    }
  }
  const data = dataOf(pending)
  if (data && data !== '[DONE]') yield JSON.parse(data) as GeminiReply
}

function encoded(events: AsyncGenerator<GeminiReply>, cancel: AbortController) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await events.next()
      if (next.done) controller.close()
      else controller.enqueue(encoder.encode('data: ' + JSON.stringify(next.value) + '\n\n'))
    },
    async cancel(reason) {
      cancel.abort(reason)
      await events.return(undefined)
    },
  })
}

/** An answer in Gemini's own error shape, so the caller's handling and retries treat it as one from the API. */
function failure(status: number, error: unknown): Response {
  return Response.json({ error }, { status })
}

/** A streamed reply, read to its end, as the response a plain request expects. */
async function wholeResponse(source: AsyncIterable<GeminiReply>, streamed: Response): Promise<Response> {
  const events: GeminiReply[] = []
  try {
    for await (const event of source) events.push(event)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    events.length = 0
  }
  if (events.length === 0)
    return failure(502, { code: 502, message: 'Gemini’s reply could not be read. Try again.', status: 'UNAVAILABLE' })
  // A stream can fail after it has started; the plain request it stands in for would have failed whole.
  const failed = events.find((event) => event.error !== undefined)
  if (failed) {
    const code = Number(failed.error?.code)
    return failure(code >= 400 && code <= 599 ? code : 502, failed.error)
  }
  return asJson(wholeReply(events), streamed)
}

/** Send every request that thinks as a stream with thought summaries on. Wraps the provider's fetch. */
export function withGeminiStreaming(fetcher: typeof fetch, limits: GeminiLimits = {}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const call = CALL.exec(url.pathname)
    if (!call || typeof init?.body !== 'string') return fetcher(input, init)
    const request = JSON.parse(init.body) as GeminiRequest
    const thinking = thinksFirst(call[2]!, request.generationConfig)
    // Images and audio have different output contracts and cannot be continued as text.
    const modalities = request.generationConfig?.responseModalities
    if (Array.isArray(modalities) && modalities.some((type) => type !== 'TEXT')) return fetcher(input, init)

    // A caller that asked for the summaries gets them; any other never sees them.
    const asked = request.generationConfig?.thinkingConfig?.includeThoughts === true
    if (thinking && !asked)
      request.generationConfig = {
        ...request.generationConfig,
        thinkingConfig: { ...request.generationConfig?.thinkingConfig, includeThoughts: true },
      }
    const body = thinking && !asked ? JSON.stringify(request) : init.body
    const plain = call[3] === 'generateContent'
    if (plain && thinking) {
      url.pathname = `${call[1]}:streamGenerateContent`
      url.searchParams.set('alt', 'sse')
    }
    const endpoint = plain && thinking ? url.href : input
    const cancel = new AbortController()
    const signal = init.signal ? AbortSignal.any([init.signal, cancel.signal]) : cancel.signal
    const response = await fetcher(endpoint, { ...init, signal, body })
    if (!response.ok || !response.body) return response

    async function* read(reply: Response) {
      for await (const event of events(reply)) yield asked ? event : withoutThoughts(event)
    }
    async function* resume(next: GeminiRequest) {
      signal.throwIfAborted()
      const reply = await fetcher(endpoint, { ...init, signal, body: JSON.stringify(next) })
      if (!reply.ok || !reply.body) {
        await reply.body?.cancel()
        throw new APICallError({
          message: 'Gemini could not continue the response (HTTP ' + reply.status + ').',
          url: url.href,
          requestBodyValues: {},
          statusCode: reply.status,
          isRetryable: false,
          responseHeaders: Object.fromEntries(reply.headers),
        })
      }
      yield* read(reply)
    }
    const source = geminiResponse(request, { ...limits, model: call[2]!, plain }, read(response), resume)
    if (plain) return wholeResponse(source, response)
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    headers.delete('content-encoding')
    headers.set('content-type', 'text/event-stream')
    return new Response(encoded(source, cancel), {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }) as typeof fetch
}
