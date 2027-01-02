import { AsyncLocalStorage } from 'node:async_hooks'
import type { ResolvedModel } from '#shared/ai/models.ts'
import type { ResearchRunLog } from './document/research.ts'

/** Trusted, per-turn constraints. Conversation and retrieved documents stay with the caller. */
export interface ResearchContext {
  /** The SDK identifies each call separately, even for identical questions in parallel. */
  callId?: string
  onReports?: (run: Omit<ResearchRunLog, 'turn'>) => void
  shouldWrapUp?: () => boolean
  model: ResolvedModel
  tokenRatio: number
  contextTokens: number
  instructions: string
}

export const researchContext = new AsyncLocalStorage<ResearchContext>()
