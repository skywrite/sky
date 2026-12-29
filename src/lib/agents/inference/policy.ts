import { z } from 'zod'
import { IMAGE_MODELS } from '#commands/all/ai/image/lib/options.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { PROFILES, RETIRED_MODELS } from '#shared/ai/defaultProfiles.ts'
import { findKey } from '#shared/ai/keychainAuthFetch.ts'
import { OPENROUTER_CHAT } from '#shared/ai/llm/openrouterProvider.ts'
import { PROVIDER_KEYS, type ProviderKeyId } from '#shared/ai/llm/providerKeys.ts'
import { SUBQ_SNAP_MODEL } from '#shared/ai/llm/subqProvider.ts'
import { XAI_RESPONSES } from '#shared/ai/llm/xaiProvider.ts'
import { JEV_MODEL, TYPESAFE_SECRET } from '#shared/ai/typesafe/client.ts'
import { failure, fieldName, ModelRejection, rejected, type Rule } from './rejection.ts'

export type Provider = ProviderKeyId | 'typesafe'
export const callSchema = z.strictObject({
  id: z.number().int().positive(),
  url: z.string().max(512),
  type: z.string().max(256),
  beta: z.string().max(512),
  data: z.string().max(32 * 1024 * 1024),
})
export type Call = z.infer<typeof callSchema>

const routes = new Map<string, Provider>([
  ['https://api.anthropic.com/v1/messages', 'anthropic'],
  ['https://api.anthropic.com/v1/messages/count_tokens', 'anthropic'],
  ['https://api.openai.com/v1/responses', 'openai'],
  ['https://api.openai.com/v1/responses/input_tokens', 'openai'],
  ['https://api.openai.com/v1/chat/completions', 'openai'],
  ['https://api.openai.com/v1/images/generations', 'openai'],
  ['https://api.openai.com/v1/images/edits', 'openai'],
  ['https://api.openai.com/v1/audio/transcriptions', 'openai'],
  [OPENROUTER_CHAT, 'openrouter'],
  ['https://api.cerebras.ai/v1/chat/completions', 'cerebras'],
  ['https://api.subq.ai/v1/chat/completions', 'subq'],
  ['https://api.subq.ai/v1/systemone', 'subq'],
  [XAI_RESPONSES, 'xai'],
  ['https://api.typesafe.ai/v1/systemone', 'typesafe'],
])
const gemini =
  /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/([a-z0-9.-]+):(?:generateContent|streamGenerateContent\?alt=sse|countTokens)$/
// An agent's machine can run an older Sky than this one, so models it was just moved off still pass.
const languageModels = [...Object.values(PROFILES), ...Object.values(RETIRED_MODELS)]
const keys = new KeychainSecretsProvider()
async function credential(provider: Provider) {
  const secret = provider === 'typesafe' ? TYPESAFE_SECRET : PROVIDER_KEYS[provider].secret
  return (await findKey(keys, secret))?.key
}

// A shared provider project can contain the owner's files, prior responses and hosted tools.
// Limit references to inline content and function definitions executed by the caller in its own VM.
const externalFields = new Set([
  'previousresponseid',
  'conversation',
  'fileid',
  'fileurl',
  'fileuri',
  'filedatauri',
  'cachedcontent',
  'container',
  'containerid',
  'vectorstoreids',
  'mcpservers',
  'connectorid',
  'promptid',
  'websearchoptions',
  'attachments',
  'filesearch',
  'filesearchstorenames',
  'urlcontext',
  'googlesearch',
  'googlesearchretrieval',
  'retrieval',
  'externalapi',
  'datastore',
  'computeruse',
  'codeexecution',
  'googlemaps',
  'skills',
  'connector',
  'documentid',
  'audioid',
])
function deny(rule: Rule, field: string): never {
  throw new ModelRejection(failure(rule, field))
}

// Mark only the data slots in the provider's actual wire format. A tool result can contain
// arbitrary keys. An image source next to it, or a lookalike block elsewhere, still needs checking.
function localData(data: Record<string, unknown>, provider: Provider) {
  const slots = new WeakSet<object>()
  const mark = (value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) slots.add(value)
  }
  if (provider === 'anthropic' && Array.isArray(data.messages)) {
    for (const message of data.messages) {
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
      for (const block of message.content) {
        if (block?.type === 'tool_use' && typeof block.name === 'string' && typeof block.id === 'string')
          mark(block.input)
      }
    }
  }
  if (provider === 'gemini') {
    for (const request of [data, data.generateContentRequest]) {
      if (!request || typeof request !== 'object') continue
      if ('contents' in request && Array.isArray(request.contents)) {
        for (const message of request.contents) {
          if (!Array.isArray(message?.parts)) continue
          for (const part of message.parts) {
            if (message.role === 'model' && typeof part?.functionCall?.name === 'string') mark(part.functionCall.args)
            if (message.role === 'user' && typeof part?.functionResponse?.name === 'string')
              mark(part.functionResponse.response)
          }
        }
      }
      if ('tools' in request && Array.isArray(request.tools))
        for (const tool of request.tools)
          if (Array.isArray(tool?.functionDeclarations))
            for (const fn of tool.functionDeclarations) mark(fn?.parameters)
    }
  }
  if (Array.isArray(data.tools)) {
    for (const tool of data.tools) {
      if (provider === 'anthropic' && !tool?.type && typeof tool?.name === 'string') mark(tool.input_schema)
      if ((provider === 'openai' || provider === 'openrouter' || provider === 'xai') && tool?.type === 'function') {
        if (typeof tool.name === 'string') mark(tool.parameters)
        if (typeof tool.function?.name === 'string') mark(tool.function.parameters)
      }
    }
  }
  return slots
}

export function checkIsolation(value: unknown, slots: WeakSet<object>, path = '', depth = 0, inline = false): void {
  if (depth > 64) deny('depth', 'request')
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkIsolation(item, slots, path + '[' + index + ']', depth + 1, inline))
    return
  }
  if (inline || slots.has(value)) {
    for (const child of Object.values(value)) checkIsolation(child, slots, '', depth + 1, true)
    return
  }
  const record = value as Record<string, unknown>
  const at = (name: string) => (path ? path + '.' : '') + fieldName(name)
  if (
    record.type === 'item_reference' ||
    record.type === 'container' ||
    (record.type === 'input_file' && !record.file_data)
  )
    deny('external_reference', at('type'))
  for (const [name, child] of Object.entries(record)) {
    if (child == null) continue
    if (
      externalFields.has(name.replaceAll('_', '').toLowerCase()) ||
      name === 'fileData' ||
      (name === 'file_data' && (typeof child !== 'string' || !child.startsWith('data:'))) ||
      (name === 'audio' && typeof child === 'object' && 'id' in child) ||
      ((name === 'image_url' || name === 'url') && typeof child === 'string' && !child.startsWith('data:'))
    )
      deny('external_reference', at(name))
    if (
      name === 'tools' &&
      (!Array.isArray(child) ||
        child.some(
          (tool) =>
            !tool || !(tool.type === 'function' || (!tool.type && (tool.input_schema || tool.functionDeclarations))),
        ))
    )
      deny('hosted_tool', at(name))
    checkIsolation(child, slots, at(name), depth + 1)
  }
}

// OpenRouter also accepts saved presets, alternate model lists, plugins and account routing.
// Only forward the Chat Completions fields the two clients use. The host controls price.
const routerFields = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'max_tokens',
  'max_completion_tokens',
  'temperature',
  'top_p',
  'seed',
  'stop',
  'reasoning',
  'reasoning_effort',
  'frequency_penalty',
  'presence_penalty',
  'response_format',
  'logprobs',
  'top_logprobs',
  'logit_bias',
])

type Payload = { model: string; body: BodyInit; image: boolean }
async function payload(call: Call, provider: Provider, googleModel?: string): Promise<Payload | null> {
  const raw = Buffer.from(call.data, 'base64')
  const image = call.url.includes('/images/')
  const audio = call.url.endsWith('/audio/transcriptions')
  if (audio || call.url.endsWith('/images/edits')) {
    if (!/^multipart\/form-data;\s*boundary=/i.test(call.type)) return null
    const data = await new Response(raw, { headers: { 'content-type': call.type } }).formData()
    const model = data.get('model')
    if (typeof model !== 'string' || data.getAll('model').length !== 1) deny('model', 'model')
    if (audio ? model !== 'gpt-transcribe' : !Object.values<string>(IMAGE_MODELS).includes(model))
      deny('model', 'model')
    if (data.getAll('n').some((n) => n !== '1')) deny('options', 'n')
    if (data.has('frame_count')) deny('options', 'frame_count')
    for (const [key, item] of data) {
      if (
        item instanceof Blob
          ? !/^(file|image|image\[\]|mask|markup)$/.test(key)
          : !/^(model|prompt|n|size|quality|background|output_format|response_format|language|temperature|stream|complexity|keywords\[\]|include\[\])$/.test(
              key,
            )
      )
        deny('options', fieldName(key))
    }
    return { body: data, model, image }
  }
  if (!/^application\/json\b/i.test(call.type)) return null
  const data = JSON.parse(raw.toString('utf8'))
  if (!data || Array.isArray(data) || typeof data !== 'object') return null
  checkIsolation(data, localData(data, provider))
  // Anthropic threads can refer to messages stored in the provider account. Guests supply inline history.
  if (provider === 'anthropic' && data.thread != null) deny('external_reference', 'thread')
  const model = googleModel ?? data.model
  if (typeof model !== 'string') deny('model', 'model')
  if ((data.n ?? 1) !== 1) deny('options', 'n')
  if (data.background === true || data.frame_count) deny('options', data.frame_count ? 'frame_count' : 'background')
  if (image) {
    if (!Object.values<string>(IMAGE_MODELS).includes(model)) deny('model', 'model')
    if (typeof data.prompt !== 'string') deny('payload', 'prompt')
    const extra = Object.keys(data).find(
      (key) => !['model', 'prompt', 'n', 'quality', 'size', 'background', 'output_format', 'complexity'].includes(key),
    )
    if (extra !== undefined) deny('options', fieldName(extra))
  } else if (call.url.endsWith('/systemone')) {
    if (model !== (provider === 'typesafe' ? JEV_MODEL : SUBQ_SNAP_MODEL)) deny('model', 'model')
  } else if (!languageModels.some((profile) => profile.provider === provider && profile.model === model))
    deny('model', 'model')
  if (provider === 'openrouter' && data.store === false) delete data.store
  if (provider === 'openrouter') {
    if (!Array.isArray(data.messages)) deny('payload', 'messages')
    const extra = Object.keys(data).find((key) => !routerFields.has(key))
    if (extra !== undefined) deny('options', fieldName(extra))
    if (data.tools?.some((tool: { type?: string }) => tool.type !== 'function')) deny('hosted_tool', 'tools')
  }
  if ((provider === 'openai' || provider === 'xai') && !image) {
    if (data.prompt || data.service_tier === 'priority') deny('options', data.prompt ? 'prompt' : 'service_tier')
    if (!call.url.endsWith('/input_tokens')) data.store = false
  }
  if (googleModel) {
    if (data.generateContentRequest?.model && data.generateContentRequest.model !== 'models/' + model)
      deny('model', 'generateContentRequest.model')
    if (data.generationConfig?.responseModalities?.includes('IMAGE'))
      deny('options', 'generationConfig.responseModalities')
  }
  return { body: JSON.stringify(data), model, image }
}

export type ReserveResult =
  | boolean
  | { maxPrice: number }
  | { denied: 'off' | 'daily-requests' | 'daily-images'; limit?: number }
export type Reserve = (
  provider: Provider | 'codex',
  model: string,
  image: boolean,
  tokenCheck?: boolean | 'probe',
) => Promise<ReserveResult>

export function deniedResponse(permission: ReserveResult): Response | null {
  if (permission === true || (typeof permission === 'object' && 'maxPrice' in permission)) return null
  if (permission === false || permission.denied === 'off') {
    return rejected(failure('disabled'))
  }
  const kind = permission.denied === 'daily-images' ? 'image' : 'request'
  const cap = permission.limit !== undefined ? ` (${permission.limit})` : ''
  return rejected(
    failure(permission.denied === 'daily-images' ? 'daily_images' : 'daily_requests', 'request', 429),
    `Daily ${kind} limit reached${cap}. Raise or clear the limit in the agent’s AI & Shared Models settings.`,
  )
}

/** The agent never supplies a credential, an arbitrary URL, request headers, or a redirect target. */
export async function forward(
  call: Call,
  signal: AbortSignal,
  reserve: Reserve,
  network: typeof fetch = fetch,
  keyFor = credential,
) {
  // Heartbeat can test this specific capability even with a broken Pi session. No credentials,
  // live conversation, caller-selected target or billable provider operation are involved.
  if (call.url === 'sky:check-model' || call.url === 'sky:check-images') {
    const image = call.url === 'sky:check-images'
    const sample = {
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'local', name: 'read_public_page', input: { url: 'https://example.org/' } },
          ],
        },
      ],
    }
    try {
      checkIsolation(sample, localData(sample, 'anthropic'))
    } catch {
      return rejected(failure('external_reference', 'messages[0].content[0].input.url'))
    }
    const allowed = await reserve(image ? 'openai' : 'anthropic', '', image, 'probe')
    return deniedResponse(allowed) ?? Response.json({ ready: true })
  }
  const match = gemini.exec(call.url)
  const provider = match ? 'gemini' : routes.get(call.url)
  if (!provider) return rejected(failure('endpoint', 'endpoint'))
  let data: Payload | null
  try {
    data = await payload(call, provider, match?.[1])
  } catch (error) {
    if (error instanceof ModelRejection) return rejected(error.problem)
    data = null
  }
  if (!data) return rejected(failure('payload'))
  const key = await keyFor(provider)
  if (!key)
    return rejected(
      failure('disconnected', 'request', 401),
      'Connect ' + provider + ' in the owner’s Sky under Settings → Connections.',
    )
  const headers = new Headers(
    provider === 'typesafe' ? { authorization: 'Bearer ' + key } : PROVIDER_KEYS[provider].headers(key),
  )
  if (typeof data.body === 'string') headers.set('content-type', 'application/json')
  if (provider === 'anthropic' && /^[a-z0-9, -]+$/.test(call.beta)) headers.set('anthropic-beta', call.beta)
  signal.throwIfAborted()
  const tokenCheck =
    call.url.endsWith('/count_tokens') || call.url.endsWith('/input_tokens') || call.url.endsWith(':countTokens')
  const permission = await reserve(provider, data.model, data.image, tokenCheck)
  const denial = deniedResponse(permission)
  if (denial) return denial
  signal.throwIfAborted()
  if (provider === 'openrouter' && typeof permission === 'object' && 'maxPrice' in permission) {
    const max = permission.maxPrice
    const json = JSON.parse(String(data.body))
    json.provider = { max_price: { prompt: max, completion: max, request: 0, image: 0 } }
    data.body = JSON.stringify(json)
  }
  const response = await network(call.url, {
    method: 'POST',
    signal,
    headers,
    body: data.body,
    redirect: 'error',
    timeout: false,
  })
  const safe = new Headers()
  for (const [name, value] of response.headers) {
    if (/^(content-type|retry-after(-ms)?|x-ratelimit-[a-z-]+|anthropic-ratelimit-[a-z-]+)$/.test(name))
      safe.set(name, value)
  }
  // Authentication errors can echo fragments of the account key. Do not pass provider error bodies through.
  if (!response.ok) {
    await response.body?.cancel()
    safe.set('content-type', 'application/json')
    const status = response.status
    const transient = status === 408 || status === 429 || status >= 500
    return rejected(failure(transient ? 'unavailable' : 'provider', 'request', status), undefined, safe)
  }
  return new Response(response.body, { status: response.status, headers: safe })
}
