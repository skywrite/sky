import { z } from 'zod'
import { agentDocument } from '#lib/agents/document.ts'
import { AssignmentView, RequestApp } from '#lib/views/schema.ts'
import { Id } from '#lib/workstreams/recordFields.ts'
import { questionCategories } from '#universal/agentRequests.ts'
import { ActionPolicySchema } from './actionOutcome.ts'
import { DecisionPolicySchema } from './decisionPolicy.ts'

export const AssignmentResource = z.enum(['publicPage', 'linkedFolder'])
export type AssignmentResource = z.infer<typeof AssignmentResource>

/** Role snapshot and progress in the shared document. Authority is checked against a separate grant. */
export const AssignmentState = z.object({
  profile: z.string().max(16_000),
  document: agentDocument.optional(),
  requestHash: z.string(),
  retries: z.number().int().default(0),
  observedSources: z.record(z.string(), z.string()).optional(),
  resourceWait: z
    .object({
      kind: AssignmentResource,
      checked: z.string().optional(),
    })
    .optional(),
  initiativeSource: z.string().optional(),
  initiativeNote: z.string().max(600).optional(),
  progress: z
    .object({
      summary: z.string().min(1).max(1200),
      notes: z.string().min(1).max(12000),
      resumeAt: z.string(),
      waitForAction: z.string().max(160).optional(),
    })
    .optional(),
  repairIncident: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  heartbeat: z.string().max(8000).optional(),
  requestApp: RequestApp.optional(),
  requestCategory: z.enum(questionCategories).optional(),
  awaitingGoAhead: z.boolean().optional(),
  completedDigest: z.string().optional(),
  approvedDigest: z.string().optional(),
  view: AssignmentView.optional(),
})

export const AssignmentSettings = z
  .object({
    mode: z.enum(['off', 'assist', 'drive']).default('off'),
    instruction: z
      .string()
      .default('Help clarify the outcome, prepare useful work, and bring me decisions that need my judgment.'),
    reviewEveryHours: z.number().min(0.25).max(720).default(24),
    maxRunsPerDay: z.number().int().min(1).max(96).optional(),
    maxRunsTotal: z.number().int().min(1).max(10000).optional(),
    decisionPolicies: z.record(Id, DecisionPolicySchema).default({}),
    actionPolicies: z.record(Id, ActionPolicySchema).default({}),
    lastReviewedAt: z.string().optional(),
    nextReviewAt: z.string().optional(),
    lastSummary: z.string().optional(),
    error: z.string().optional(),
  })
  .passthrough()

export type AssignmentSettings = z.infer<typeof AssignmentSettings>
