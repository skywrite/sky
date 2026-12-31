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

// Only inspect small, complete JSON errors. A stalled or oversized error page
// must not hold up the handoff. Never sample a successful event stream.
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
  else if (reply.format === 'json') Object.assign(reply, await errorFields(response.body))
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
