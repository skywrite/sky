import { z } from 'zod'

// Only schema names may cross into the run ledger. Unknown object keys can themselves be user data.
const fields = new Set([
  'messages',
  'content',
  'contents',
  'parts',
  'input',
  'tools',
  'tool_choice',
  'model',
  'type',
  'source',
  'url',
  'image_url',
  'file_id',
  'file_data',
  'fileData',
  'audio',
  'audio_id',
  'thread',
  'conversation',
  'previous_response_id',
  'mcp_servers',
  'container',
  'cachedContent',
  'attachments',
  'functionCall',
  'args',
  'functionResponse',
  'response',
  'generateContentRequest',
  'generationConfig',
  'responseModalities',
  'n',
  'frame_count',
  'background',
  'prompt',
  'service_tier',
  'provider',
  'plugins',
  'request',
  'endpoint',
])
export function fieldName(name: string) {
  return fields.has(name) ? name : '*'
}

const explanations = {
  endpoint: 'The shared connection does not support this endpoint.',
  payload: 'Use the supported request format and inline content.',
  depth: 'Reduce the nesting of the request.',
  external_reference: 'Use inline content. Shared models cannot retrieve external or saved resources.',
  hosted_tool: 'Use a local function. Provider-hosted tools are unavailable on this connection.',
  model: 'Choose a supported shared model for this task.',
  options: 'Remove unsupported provider options.',
  disconnected: 'Connect the provider in the owner’s Settings → Connections.',
  disabled: 'Shared model access is off in AI & Shared Models.',
  daily_requests: 'The shared daily request limit has been reached.',
  daily_images: 'The shared daily image limit has been reached.',
  provider: 'The provider refused the request. Check the selected model and connection.',
  unavailable: 'The provider is temporarily unavailable.',
  busy: 'The shared connection is busy.',
}
export type Rule = keyof typeof explanations
export const modelFailure = z.strictObject({
  code: z.literal('MODEL_REQUEST_REJECTED'),
  component: z.literal('parent.inference'),
  rule: z.enum(Object.keys(explanations) as Rule[]),
  field: z
    .string()
    .max(240)
    .refine((value) =>
      value.split('.').every((part) => {
        const key = part.replace(/(\[\d+\])+$/, '')
        return key === '*' || fields.has(key)
      }),
    ),
  status: z.number().int().min(400).max(599),
  retryable: z.boolean(),
})
export type ModelFailure = z.infer<typeof modelFailure>

// An agent can correct a malformed request locally. A refusal cannot authorize changes to
// provider access, credentials or shared limits.
export function repairableRequest(problem: ModelFailure) {
  return ['options', 'payload', 'depth'].includes(problem.rule)
}

export function failure(rule: Rule, field = 'request', status = 403): ModelFailure {
  return {
    code: 'MODEL_REQUEST_REJECTED',
    component: 'parent.inference',
    rule,
    field: field.length <= 240 ? field : 'request',
    status,
    retryable: rule === 'unavailable' || rule === 'busy',
  }
}

export function describeFailure(problem: ModelFailure) {
  return `Shared model request failed (HTTP ${problem.status}, ${problem.rule} at ${problem.field}). ${explanations[problem.rule]}`
}

// SDKs often replace the body with a generic error or a formatted string. The host strips
// upstream headers and supplies this one itself. Never parse arbitrary provider or page text.
const header = 'x-sky-model-failure'
export function rejected(problem: ModelFailure, message?: string, headers = new Headers()) {
  headers.set(header, JSON.stringify(problem))
  return Response.json(
    { error: { ...problem, message: message ?? describeFailure(problem) } },
    { status: problem.status, headers },
  )
}

export function readFailure(headers?: Headers | Record<string, string>) {
  const value = headers instanceof Headers ? headers.get(header) : headers?.[header]
  if (!value || value.length > 1024) return
  try {
    return modelFailure.safeParse(JSON.parse(value)).data
  } catch {
    return
  }
}

export class ModelRejection extends Error {
  constructor(readonly problem: ModelFailure) {
    super(describeFailure(problem))
  }
}

export function rejectionFrom(error: unknown): ModelFailure | undefined {
  for (let i = 0; i < 5 && error instanceof Error; i++) {
    if (error instanceof ModelRejection) return error.problem
    const sdk = error as Error & { responseHeaders?: Record<string, string>; lastError?: unknown }
    const problem = readFailure(sdk.responseHeaders)
    if (problem) return problem
    error = sdk.lastError ?? sdk.cause
  }
}
