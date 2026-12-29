import { AsyncLocalStorage } from 'node:async_hooks'
import type { LanguageModelV4Usage } from '@ai-sdk/provider'
import type { Effort } from '#universal/ai/effort.ts'

interface ResponseOptions {
  contextWindow?: number
  onContinue?: () => void
  /** Opt in only for a fresh, non-streaming generation without tools. Report the effort that actually ran. */
  retryAtLowerEffort?: (effort: Effort) => void
  onPartUsage?: (part: 'prefix' | 'suffix', usage: LanguageModelV4Usage) => void
}

const responses = new AsyncLocalStorage<ResponseOptions>()

/** Keep progress, budget and billing scoped to the current generation, off the provider request. */
export function withResponseOptions<T>(options: ResponseOptions, call: () => T): T {
  return responses.run({ ...responses.getStore(), ...options }, call)
}

export function responseOptions() {
  return responses.getStore()
}

/** A repeated prompt can be billed twice, but occupies the context window only once. */
export function promptTokens(usage: Pick<LanguageModelV4Usage, 'raw'>): number | undefined {
  const tokens = usage.raw?.skyPromptTokens
  return typeof tokens === 'number' ? tokens : undefined
}
