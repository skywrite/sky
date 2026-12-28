import { z } from 'zod'
import { hash } from '#lib/outbox/files.ts'
import type { Findings, ReviewStage } from './discussion.ts'

// A request describes the work and the decision. A destination (machine, checkout, harness
// or terminal) is always selected by the receiving Sky. No guest-supplied launch parameters.
const line = z
  .string()
  .trim()
  .min(1)
  .max(120)
  // Keep Unicode property escapes out of the JSON schemas sent to model providers.
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value))
const note = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .regex(/^[^\0\u202a-\u202e\u2066-\u2069]+$/)
const commit = z.string().regex(/^[a-f0-9]{40}$/)
export const version = z.string().regex(/^[a-f0-9]{64}$/)
export const reviewBrief = z.strictObject({
  title: line,
  problem: note,
  change: note,
  checks: note,
  risks: note,
})

export const maxPatch = 256 * 1024
export const maxOpen = 12
export const codeReview = reviewBrief.extend({
  kind: z.literal('code-review'),
  base: commit,
  patch: z.string().min(1).max(maxPatch),
})

// Each allowed project must have an owner-side resolver. No repository paths cross the wire.
export const request = z.strictObject({
  project: z.literal('sky'),
  review: codeReview,
})
export type InvolvementRequest = z.infer<typeof request>
export type ReviewBrief = z.infer<typeof reviewBrief>

// Immutable content identity for replay across restarts, even after a decision has been delivered.
export const revisionOf = (item: InvolvementRequest) => hash(JSON.stringify(request.parse(item)))
export const decision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('changes'), feedback: z.string().trim().min(1).max(4000) }),
  z.strictObject({ action: z.literal('local') }),
  z.strictObject({ action: z.literal('incorporated') }),
])
export type Decision = z.infer<typeof decision>
export const receipt = z.strictObject({ version, decision })
const response = z.strictObject({ protocol: z.literal(1), agent: z.string().min(1).max(40) })
export const pendingReport = response.extend({ versions: z.array(version).max(maxOpen) })
export const reviewReport = response.extend({ item: request })
export const receiptReport = response.extend({ received: version })

export type ReviewCheck = 'current' | 'applies' | 'present' | 'conflict'
export interface Assessment {
  head: string
  check: ReviewCheck
  files: string[]
}
export interface ReviewProject {
  name: string
  folder: string
  validate: (item: InvolvementRequest) => void
  assess: (item: InvolvementRequest) => Promise<Assessment>
}
export interface PendingRequest {
  receivedAt?: number
  recommendation?: Findings['recommendation']
  projectName: string
  version: string
  title: string
  project: InvolvementRequest['project']
  kind: InvolvementRequest['review']['kind']
  reviewing: boolean
  stage?: ReviewStage
  /** The recommendation is a new reason for the owner to look at the same proposal. */
  outcome?: string
}
