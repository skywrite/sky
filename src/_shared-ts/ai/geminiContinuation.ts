import type { LanguageModelV4Usage } from '@ai-sdk/provider'
import { effectiveEffort, effortLevels } from '#universal/ai/effort.ts'
import type { GeminiReply } from './llm/geminiStreamFetch.ts'
import { responseOptions } from './responseOptions.ts'

const GEMINI_RESPONSE_TOKENS = 65_536

export interface GeminiRequest {
  generationConfig?: { thinkingConfig?: Record<string, unknown>; maxOutputTokens?: number } & Record<string, unknown>
  continuationToken?: string
  [field: string]: unknown
}

export interface GeminiUsage {
  promptTokenCount?: number
  toolUsePromptTokenCount?: number
  candidatesTokenCount?: number
  thoughtsTokenCount?: number
  totalTokenCount?: number
  cachedContentTokenCount?: number
}

export interface GeminiLimits {
  contextWindow?: number
  /** Some SDKs always serialize the model's default, even when the caller didn't specify a limit. */
  implicitMaxTokens?: number
}

function partUsage(usage: GeminiUsage): LanguageModelV4Usage {
  const input = (usage.promptTokenCount ?? 0) + (usage.toolUsePromptTokenCount ?? 0)
  const cacheRead = usage.cachedContentTokenCount ?? 0
  const text = usage.candidatesTokenCount ?? 0
  const reasoning = usage.thoughtsTokenCount ?? 0
  return {
    inputTokens: { total: input, noCache: input - cacheRead, cacheRead, cacheWrite: undefined },
    outputTokens: { total: text + reasoning, text, reasoning },
  }
}

function addUsage(first: GeminiUsage, second: GeminiUsage = {}): GeminiUsage {
  const combined = { ...first, ...second }
  for (const key of [
    'promptTokenCount',
    'toolUsePromptTokenCount',
    'candidatesTokenCount',
    'thoughtsTokenCount',
    'totalTokenCount',
    'cachedContentTokenCount',
  ] as const) {
    if (first[key] !== undefined || second[key] !== undefined) combined[key] = (first[key] ?? 0) + (second[key] ?? 0)
  }
  return combined
}

/** A continuation reuses the original input. Its output allowance includes the prefix already generated. */
function nextBudget(usage: GeminiUsage, window: number) {
  const used =
    usage.candidatesTokenCount === undefined && usage.thoughtsTokenCount === undefined
      ? GEMINI_RESPONSE_TOKENS
      : (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0)
  const remaining = window - (usage.promptTokenCount ?? 0) - (usage.toolUsePromptTokenCount ?? 0)
  const budget = Math.min(used + GEMINI_RESPONSE_TOKENS, remaining)
  return budget > used ? budget : undefined
}

/**
 * Resume a single generation below both SDKs, before a tool can execute or JSON can be validated.
 * Stream prose immediately. Hold a tool and everything after it until the provider confirms a complete step.
 * A cutoff containing a call is ambiguous. Never splice its arguments, execute it or replay it.
 */
export function geminiResponse(
  request: GeminiRequest,
  limits: GeminiLimits & { model: string; plain: boolean },
  first: AsyncIterable<GeminiReply>,
  resume: (next: GeminiRequest) => AsyncIterable<GeminiReply>,
) {
  const options = responseOptions()
  const window = Math.min(limits.contextWindow ?? Infinity, options?.contextWindow ?? Infinity)
  const configured = request.generationConfig?.maxOutputTokens
  const canResume = !request.continuationToken && (configured === undefined || configured === limits.implicitMaxTokens)
  // A caller can opt into a fresh draft at lower effort if the provider gives no resume token.
  // Interactive replies and tool loops must never restart at a different effort.
  const retry =
    limits.plain && !request.tools && request.generationConfig?.thinkingConfig?.thinkingBudget === undefined
      ? options?.retryAtLowerEffort
      : undefined

  async function* read() {
    let source = first
    let prefix: GeminiUsage | undefined
    for (;;) {
      let usage: GeminiUsage = {}
      let reason: string | undefined
      let token: string | undefined
      let tool = false
      let failed = false
      const pending: GeminiReply[] = []
      for await (const event of source) {
        if (event.usageMetadata) usage = event.usageMetadata
        const candidate = event.candidates?.[0]
        if (candidate?.finishReason) reason = candidate.finishReason
        if (candidate?.continuationToken != null) {
          if (typeof candidate.continuationToken !== 'string' || !candidate.continuationToken.trim()) failed = true
          else token = candidate.continuationToken
        }
        if (event.error || event.promptFeedback?.blockReason || (event.candidates?.length ?? 0) > 1) failed = true
        if (
          event.candidates?.some((item) =>
            item.content?.parts?.some((part) => part.functionCall || part.executableCode || part.codeExecutionResult),
          )
        )
          tool = true

        // Usage can arrive after the finish signal. Wait for it before deciding whether a suffix fits.
        if (retry || tool || reason) pending.push(event)
        else yield event
      }
      const recover = reason === 'MAX_TOKENS' && canResume && !prefix && !failed && !tool
      if (recover && !token && retry) {
        const profile = { provider: 'gemini', model: limits.model, options: request.generationConfig }
        const levels = effortLevels(profile)
        const effort = effectiveEffort(profile)
        const next = effort && levels[levels.indexOf(effort) - 1]
        if (next) {
          options?.onPartUsage?.('prefix', partUsage(usage))
          retry(next)
          prefix = usage
          source = resume({
            ...request,
            generationConfig: {
              ...request.generationConfig,
              thinkingConfig: { ...request.generationConfig?.thinkingConfig, thinkingLevel: next },
            },
          })
          continue
        }
      }
      const budget = nextBudget(usage, window)
      if (recover && token && budget) {
        options?.onPartUsage?.('prefix', partUsage(usage))
        // Suppress the intermediate finish and token, retaining the text and signed parts.
        for (const event of pending) {
          const candidate = event.candidates?.[0]
          if (candidate?.content) yield { candidates: [{ index: candidate.index, content: candidate.content }] }
        }
        options?.onContinue?.()
        prefix = usage
        source = resume({
          ...request,
          continuationToken: token,
          generationConfig: { ...request.generationConfig, maxOutputTokens: budget },
        })
        continue
      }

      if (prefix) options?.onPartUsage?.('suffix', partUsage(usage))
      const release = !tool || (!failed && (reason === 'STOP' || reason === 'CONTINUATION'))
      for (const event of pending) {
        const visible = release ? event : withoutContent(event)
        yield prefix && (event.usageMetadata || event.candidates?.[0]?.finishReason)
          ? { ...visible, usageMetadata: addUsage(prefix, event.usageMetadata ?? usage) }
          : visible
      }
      return
    }
  }
  return read()
}

function withoutContent(reply: GeminiReply): GeminiReply {
  return { ...reply, candidates: reply.candidates?.map(({ content: _content, ...rest }) => rest) }
}
