import { z } from 'zod'
import type { Effort } from '#universal/ai/effort.ts'

// These codes cross both the private relay and the guest-to-owner broker. Neither
// provider strings nor guest-supplied prose belong in Activity or a fallback notice.
export const providerCode = z.enum([
  'invalid_request_error',
  'invalid_api_key',
  'invalid_json_schema',
  'invalid_tool_schema',
  'unsupported_parameter',
  'unsupported_value',
  'context_length_exceeded',
  'model_not_found',
  'model_not_available',
  'permission_denied',
  'authentication_error',
  'rate_limit_exceeded',
  'usage_limit_reached',
  'insufficient_quota',
  'server_error',
  'bad_gateway',
  'service_unavailable',
  'overloaded_error',
])
export const providerField = z.enum([
  'input',
  'tools',
  'model',
  'reasoning',
  'reasoning.effort',
  'text.format',
  'stream',
])
const transport = {
  dns: 'DNS lookup failed',
  tls: 'TLS negotiation failed',
  timeout: 'the connection timed out',
  reset: 'the connection was reset',
  refused: 'the connection was refused',
  network: 'network error',
}
const formats = {
  html: 'HTML',
  json: 'JSON',
  text: 'plain text',
  stream: 'an event stream',
  other: 'an unexpected content type',
  missing: 'no content type',
}
export const codexDiagnostic = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('response'),
    status: z.number().int().min(100).max(599),
    format: z.enum(Object.keys(formats) as (keyof typeof formats)[]),
    empty: z.literal(true).optional(),
    challenge: z.literal(true).optional(),
    code: providerCode.optional(),
    field: providerField.optional(),
  }),
  z.strictObject({ kind: z.literal('transport'), cause: z.enum(Object.keys(transport) as (keyof typeof transport)[]) }),
  z.strictObject({ kind: z.literal('login') }),
  z.strictObject({ kind: z.literal('deadline') }),
  z.strictObject({ kind: z.literal('relay') }),
])
export type CodexDiagnostic = z.infer<typeof codexDiagnostic>
export type CodexRelayFailure = {
  model: string
  effort?: Effort
  elapsedMs: number
  refreshed: boolean
  relayStatus: number
  diagnostic: CodexDiagnostic
}

// Keep the original shared rejection envelope intact. Diagnostics never decide
// whether to switch harnesses, even if the other end runs an older Sky.
export const diagnosticHeader = 'x-sky-codex-diagnostic'
export function readCodexDiagnostic(headers: Headers) {
  const value = headers.get(diagnosticHeader)
  if (!value || value.length > 512) return
  try {
    return codexDiagnostic.safeParse(JSON.parse(value)).data
  } catch {
    return
  }
}

export function describeCodexDiagnostic(issue: CodexDiagnostic) {
  if (issue.kind === 'login') return 'Sky could not get a Codex login on the Mac.'
  if (issue.kind === 'deadline') return 'The Codex request timed out on the Mac.'
  if (issue.kind === 'relay') return 'The Codex relay failed locally on the Mac.'
  if (issue.kind === 'transport') return 'Sky could not reach Codex (' + transport[issue.cause] + ').'
  const http = 'HTTP ' + issue.status
  if (issue.status >= 300 && issue.status < 400) return 'Sky blocked a Codex redirect (' + http + ').'
  const reason = issue.challenge ? 'browser challenge' : issue.empty ? 'no body' : formats[issue.format]
  const details = [reason, issue.code, issue.field].filter(Boolean).join(', ')
  if (issue.status === 429) return 'Codex reached a rate limit (' + http + ', ' + details + ').'
  if (issue.status === 401) return 'Codex rejected the login (' + http + ', ' + details + ').'
  return 'Codex returned ' + http + ' (' + details + ').' + (issue.status < 300 ? ' Sky expected an event stream.' : '')
}
