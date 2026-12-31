import { z } from 'zod'
import { PROFILES } from '#shared/ai/models.ts'
import { codexPreset } from '#universal/ai/codex.ts'
import { isEffort } from '#universal/ai/effort.ts'
import { diagnosticHeader, type CodexDiagnostic, type CodexRelayFailure } from './codexDiagnostic.ts'
import { signIn } from './codexLogin.ts'
import { responseDiagnostic, transportDiagnostic } from './codexResponse.ts'
import { checkIsolation, deniedResponse, type Call, type Reserve } from './policy.ts'
import { failure, rejected, type ModelFailure } from './rejection.ts'

const endpoint = 'https://chatgpt.com/backend-api/codex/responses'
const localTool = z.strictObject({
  type: z.enum(['function', 'custom']),
  name: z.string(),
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  strict: z.boolean().optional(),
  format: z.record(z.string(), z.unknown()).optional(),
})
const tools = z.array(
  z.union([
    localTool,
    z.strictObject({
      type: z.literal('namespace'),
      name: z.string(),
      description: z.string().optional(),
      tools: z.array(localTool),
    }),
  ]),
)
const request = z.strictObject({
  model: z.string(),
  stream: z.literal(true),
  store: z.literal(false),
  input: z
    .array(
      z.looseObject({
        type: z.enum([
          'additional_tools',
          'message',
          'function_call',
          'function_call_output',
          'custom_tool_call',
          'custom_tool_call_output',
          'reasoning',
          'compaction',
          'compaction_trigger',
          'tool_search_call',
          'tool_search_output',
        ]),
        tools: tools.optional(),
      }),
    )
    .min(1),
  instructions: z.string().optional(),
  tools: tools.optional(),
  tool_choice: z.literal('auto'),
  parallel_tool_calls: z.boolean(),
  reasoning: z.record(z.string(), z.unknown()).optional(),
  include: z.array(z.literal('reasoning.encrypted_content')).optional(),
  prompt_cache_key: z.string().max(256).optional(),
  text: z.record(z.string(), z.unknown()).optional(),
  client_metadata: z.record(z.string(), z.string()).optional(),
})

/** Native Codex puts tool definitions in additional_tools and groups local functions in namespaces.
 * Check those slots separately. A general Responses request or a hosted tool cannot select this grant. */
function parse(call: Call) {
  if (call.url !== 'sky:codex' || call.beta || call.type !== 'application/json') return
  const data = request.parse(JSON.parse(Buffer.from(call.data, 'base64').toString('utf8')))
  if (!Object.values(PROFILES).some((p) => codexPreset(p) && p.model === data.model)) return

  let declared = !!data.tools?.length
  for (const item of data.input) {
    if (item.tools) {
      if (item.type !== 'additional_tools') return
      declared ||= item.tools.length > 0
    }
  }
  if (!declared) return
  // Check the remaining payload with the same inline-only policy as API inference.
  checkIsolation(
    { ...data, tools: undefined, input: data.input.map((item) => ({ ...item, tools: undefined })) },
    new WeakSet(),
  )
  return data
}

export async function forwardCodex(
  call: Call,
  signal: AbortSignal,
  reserve: Reserve,
  network: typeof fetch = fetch,
  auth = signIn,
  observe?: (report: CodexRelayFailure) => Promise<void>,
) {
  if (call.url === 'sky:check-codex' && !call.data && !call.beta && !call.type) {
    // Check the live registration and grant without looking up credentials or using quota.
    return deniedResponse(await reserve('codex', '', false, true)) ?? Response.json({ ready: true })
  }
  let data
  try {
    data = parse(call)
  } catch {
    return rejected(failure('payload'))
  }
  if (!data) return rejected(failure('endpoint'))
  const started = performance.now()
  const { model, reasoning } = data
  let refreshed = false
  const signedOut = failure('disconnected', 'request', 401)
  const unavailable = failure('unavailable', 'request', 502)
  const fail = (problem: ModelFailure, diagnostic: CodexDiagnostic) => {
    if (signal.aborted) {
      // A guest cancellation or shutdown isn't a provider outage.
      if (signal.reason?.name !== 'TimeoutError') signal.throwIfAborted()
      diagnostic = { kind: 'deadline' }
      problem = unavailable
    }
    const report: CodexRelayFailure = {
      model,
      ...(isEffort(reasoning?.effort) && { effort: reasoning.effort }),
      elapsedMs: Math.round(performance.now() - started),
      refreshed,
      relayStatus: problem.status,
      diagnostic,
    }
    // Activity is independent of the guest and must never gate its recovery.
    if (observe)
      void Promise.resolve()
        .then(() => observe(report))
        .catch(() => {})
    return rejected(problem, undefined, new Headers({ [diagnosticHeader]: JSON.stringify(diagnostic) }))
  }
  try {
    for (;;) {
      signal.throwIfAborted()
      const denied = deniedResponse(await reserve('codex', data.model, false, 'probe'))
      if (denied) return denied
      const session = await auth(refreshed, signal).catch(() => undefined)
      if (!session) return fail(signedOut, { kind: 'login' })
      const limit = deniedResponse(await reserve('codex', data.model, false))
      if (limit) return limit
      signal.throwIfAborted()
      const headers = new Headers({
        authorization: 'Bearer ' + session.token,
        'chatgpt-account-id': session.account,
        'content-type': 'application/json',
        accept: 'text/event-stream',
        originator: 'sky',
        'user-agent': 'sky/1 (Codex)',
        'x-openai-internal-codex-responses-lite': 'true',
        'x-codex-exclude': 'tools,usage.attribution',
      })
      const thread = z.uuid().safeParse(data.client_metadata?.thread_id)
      if (thread.success) {
        headers.set('thread-id', thread.data)
        headers.set('session-id', thread.data)
      }
      const options: RequestInit & { timeout: false } = {
        method: 'POST',
        // Never follow redirects with the Mac's credentials. Keep the status for diagnosis.
        redirect: 'manual',
        headers,
        body: JSON.stringify(data),
        signal,
        timeout: false,
      }
      let response: Response
      try {
        response = await network(endpoint, options)
      } catch (error) {
        return fail(unavailable, transportDiagnostic(error))
      }
      if (response.ok && response.body && response.headers.get('content-type')?.startsWith('text/event-stream'))
        return new Response(response.body, { headers: { 'content-type': 'text/event-stream' } })
      if (response.status === 401 && !refreshed) {
        void response.body?.cancel().catch(() => {})
        refreshed = true
        continue
      }
      const problem =
        response.status === 401
          ? signedOut
          : failure('provider', 'request', response.status >= 400 ? response.status : 502)
      return fail(problem, await responseDiagnostic(response))
    }
  } catch {
    return fail(unavailable, { kind: 'relay' })
  }
}
