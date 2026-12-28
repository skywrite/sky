import { z } from 'zod'
import type { Application } from './application.ts'
import { request, version, type InvolvementRequest, type ReviewBrief } from './protocol.ts'

// The original evidence digest stays the thread identity. A round always refers to one
// particular revision, even if that revision is subsequently superseded.
const text = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .regex(/^[^\0\u202a-\u202e\u2066-\u2069]+$/)
const round = z.number().int().nonnegative()
export const reviewTools = {
  read_proposal: z.strictObject({ offset: z.number().int().nonnegative().optional() }),
  discuss_with_agent: z.strictObject({
    round,
    kind: z.enum(['question', 'revision']),
    message: text,
  }),
  wait_for_agent: z.strictObject({}),
  propose_final_fixes: z.strictObject({
    round,
    recommendation: z.enum(['ready', 'changes', 'decline', 'blocked']),
    summary: text,
    fixes: text,
    checks: text,
    risks: text,
  }),
  // The host owns the question, patch, checkout and checks. No tool argument
  // can stand in for an answer from the person using the terminal.
  request_approval: z.strictObject({}),
}
export type ReviewTool = keyof typeof reviewTools
export type ConfirmReview = (message: string, signal: AbortSignal) => Promise<'accept' | 'decline' | 'cancel'>
export type Findings = z.infer<typeof reviewTools.propose_final_fixes>
export const discussionKey = z.strictObject({ version, id: z.uuid() })
// The guest can collect only a pending message for its own registration through
// its private broker. The HTTP wake-up carries no instructions or authority.
export const collectReview = discussionKey.extend({ op: z.literal('review.collect') })
// Bound the context sent on each turn. The owner retains every round.
export const contextRounds = 12
export const reviewMessage = discussionKey.extend({
  against: version,
  kind: z.enum(['question', 'revision']),
  message: text,
  history: z.array(z.strictObject({ reviewer: text, agent: text })).max(contextRounds),
})
export type ReviewMessage = z.infer<typeof reviewMessage>
export const response = z.strictObject({
  message: text,
  blocked: z.boolean(),
  revision: request.optional(),
})
export type ReviewReply = z.infer<typeof response>
export const discussionReport = discussionKey.extend({
  agent: z.string().min(1).max(40),
  protocol: z.literal(1),
  reply: response.optional(),
})
export interface Round {
  id: string
  against: string
  kind: ReviewMessage['kind']
  message: string
  answer?: { text: string; blocked: boolean; revision?: string }
}
export interface Discussion {
  rounds: Round[]
  final?: Findings
  application?: Application
  /** A recoverable delivery problem. There is still only one outstanding question. */
  problem?: string
  help?: 'software' | 'security' | 'machine'
}
export type ReviewStage = 'discussing' | 'waiting' | 'blocked' | 'final' | 'paused' | 'approval' | Application['status']
export function reviewStage(thread: Discussion, connected = true): ReviewStage {
  if (thread.application) return thread.application.status
  if (thread.final?.recommendation === 'ready') return 'approval'
  if (thread.final) return 'final'
  if (!connected) return 'paused'
  const last = thread.rounds.at(-1)
  if (thread.problem || last?.answer?.blocked) return 'blocked'
  return last && !last.answer ? 'waiting' : 'discussing'
}
export function latestRevision(original: string, thread?: Discussion) {
  return thread?.rounds.findLast((turn) => turn.answer?.revision)?.answer?.revision ?? original
}

export type ReviewWorker = (
  message: ReviewMessage,
  evidence: InvolvementRequest,
  signal: AbortSignal,
  withheld?: readonly (keyof ReviewBrief)[],
) => Promise<ReviewReply>
