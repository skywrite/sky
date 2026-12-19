import type { LanguageModelUsage } from 'ai'
import type { ResolvedModel } from './models.ts'

const GEMINI_RESPONSE_TOKENS = 65_536

/**
 * After MAX_TOKENS, Gemini can resume the identical prompt and return just the suffix.
 * Its output budget is cumulative. Allow one more response within the window, never
 * extending an explicit budget (including the one we set on a continuation).
 */
export function geminiContinuation(
  request: ResolvedModel,
  token: unknown,
  usage: LanguageModelUsage,
): ResolvedModel | undefined {
  if (typeof token !== 'string' || !token || request.maxOutputTokens !== undefined) return
  const used = usage.outputTokens ?? GEMINI_RESPONSE_TOKENS
  const remainingWindow = (request.contextWindow ?? Infinity) - (usage.inputTokens ?? 0)
  const maxOutputTokens = Math.min(used + GEMINI_RESPONSE_TOKENS, remainingWindow)
  if (maxOutputTokens <= used) return
  return {
    ...request,
    maxOutputTokens,
    providerOptions: {
      ...request.providerOptions,
      google: { ...request.providerOptions?.google, continuationToken: token },
    },
  }
}
