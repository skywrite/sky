import { z } from 'zod'
import { dataOf, EVENT_END } from '#shared/ai/llm/serverSentEvents.ts'
import { providerCode, providerField, type CodexDiagnostic } from './codexDiagnostic.ts'

type Reply = Extract<CodexDiagnostic, { kind: 'response' }>

function format(headers: Headers): Reply['format'] {
  const mime = headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (!mime) return 'missing'
  if (mime === 'application/json' || mime.endsWith('+json')) return 'json'
  if (mime === 'text/html') return 'html'
  if (mime === 'text/plain') return 'text'
  if (mime === 'text/event-stream') return 'stream'
  return 'other'
}

const opening = z.object({
  type: z.enum(['response.created', 'response.in_progress', 'response.completed']),
  response: z.object({ id: z.string().min(1) }),
})

async function startsWithResponse(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder()
  let remaining = 64 * 1024
  let pending = ''
  while (remaining > 0) {
    const { value, done } = await reader.read()
    if (done) return false
    const chunk = value.subarray(0, remaining)
    remaining -= chunk.length
    const piece = decoder.decode(chunk, { stream: true })
    pending += piece
    if (pending.startsWith('<') || pending.startsWith('{') || pending.startsWith('[')) return false
    if (!piece.includes('\n')) continue
    const blocks = pending.split(EVENT_END)
    pending = blocks.pop()!
    for (const block of blocks) {
      const lines = block.split(/\r?\n/).filter((line) => line && !line.startsWith(':'))
      if (!lines.length) continue
      if (lines.some((line) => !/^(data|event|id|retry):/.test(line))) return false
      const data = dataOf(block)
      if (!data) return false
      try {
        const first = opening.safeParse(JSON.parse(data)).data
        return !!first && lines.every((line) => !line.startsWith('event:') || line.slice(6).trim() === first.type)
      } catch {
        return false
      }
    }
  }
  return false
}

/** Codex can return a valid Responses stream without Content-Type. Inspect only
 * the first event on a second branch so the CLI gets the exact original bytes. */
export async function codexStream(response: Response, signal: AbortSignal) {
  if (!response.ok || !response.body || response.headers.get('cf-mitigated') === 'challenge') return
  const type = format(response.headers)
  if (type === 'stream') return response.body
  if (type !== 'missing') return

  signal.throwIfAborted()
  const [probe, original] = response.body.tee()
  const reader = probe.getReader()
  // A single branch's cancellation can wait for the other branch to finish.
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  let accepted = false
  try {
    accepted = await startsWithResponse(reader)
    if (accepted) return original
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    if (!accepted) void original.cancel().catch(() => {})
  }
}

// Only inspect small, complete JSON errors. A stalled or oversized error page
// must not hold up the handoff.
async function errorFields(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const bytes = new Uint8Array(8192)
  let size = 0
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    void reader.cancel().catch(() => {})
  }, 200)
  try {
    while (!expired) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.length > bytes.length) return
      bytes.set(value, size)
      size += value.length
    }
    if (expired) return
    const data = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)))
    const error = data?.error ?? data?.detail ?? data
    const code = providerCode.safeParse(error?.code).data ?? providerCode.safeParse(error?.type).data
    const field = providerField.safeParse(error?.param).data
    return { ...(code && { code }), ...(field && { field }) }
  } catch {
    // The status and content type are still useful for malformed or interrupted replies.
    return
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => {})
  }
}

export async function responseDiagnostic(response: Response): Promise<CodexDiagnostic> {
  if (!response.status) return { kind: 'transport', cause: 'network' }
  const reply: Reply = { kind: 'response', status: response.status, format: format(response.headers) }
  if (response.headers.get('cf-mitigated') === 'challenge') reply.challenge = true
  if (!response.body) reply.empty = true
  else if (response.body.locked) return reply
  else if (reply.format === 'json' || (response.status >= 400 && reply.format === 'missing'))
    Object.assign(reply, await errorFields(response.body))
  else void response.body.cancel().catch(() => {})
  return reply
}

export function transportDiagnostic(error: unknown): CodexDiagnostic {
  const failure = error as { code?: unknown; cause?: { code?: unknown }; name?: unknown } | null
  const code = failure?.cause?.code ?? failure?.code
  const kind = 'transport'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'DNSLookupFailed') return { kind, cause: 'dns' }
  if (code === 'ETIMEDOUT' || code === 'Timeout' || failure?.name === 'TimeoutError') return { kind, cause: 'timeout' }
  if (code === 'ECONNRESET' || code === 'ConnectionClosed') return { kind, cause: 'reset' }
  if (code === 'ECONNREFUSED' || code === 'ConnectionRefused') return { kind, cause: 'refused' }
  if (typeof code === 'string' && /^(ERR_TLS_|CERT_|UNABLE_TO_VERIFY_|DEPTH_ZERO_SELF_SIGNED_CERT|EPROTO)/.test(code))
    return { kind, cause: 'tls' }
  return { kind, cause: 'network' }
}
