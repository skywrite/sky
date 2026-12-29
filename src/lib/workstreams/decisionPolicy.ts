import { z } from 'zod'
import { Id as DecisionId } from './recordFields.ts'

export const DecisionAssumptionSchema = z.object({
  id: DecisionId,
  statement: z.string().min(1).max(2400),
  status: z.enum(['unconfirmed', 'confirmed', 'rejected']).default('unconfirmed'),
  sourceIds: z.array(DecisionId).default([]),
  sourceVersions: z.record(z.string(), z.string()).default({}),
  confirmedBy: z.string().max(500).optional(),
})

const EvidenceSchema = z.object({ sourceId: DecisionId, quote: z.string().min(1).max(2000) })
export const DecisionAssessmentSchema = z.object({
  activityId: DecisionId,
  choiceId: z.string().max(100),
  recommendation: z.string().min(1).max(4000),
  rationale: z.string().min(1).max(6000),
  confidence: z.number().min(0).max(1),
  options: z
    .array(
      z.object({
        id: z.string().max(100),
        label: z.string().max(1000),
        advantages: z.array(z.string().max(1200)).max(5),
        disadvantages: z.array(z.string().max(1200)).max(5),
      }),
    )
    .max(10),
  evidence: z.array(EvidenceSchema).max(30),
  assumptionIds: z.array(DecisionId).max(30),
  stakeholderEvidence: z.array(EvidenceSchema.extend({ stakeholderId: DecisionId })).max(30),
  risks: z.array(z.string().max(1200)).max(10),
  contradictions: z.array(z.string().max(1200)).max(10),
  requiresHuman: z.boolean(),
  escalationReason: z.string().max(2400),
})

export const DecisionRecordSchema = z.object({
  id: DecisionId,
  activityId: DecisionId,
  at: z.string(),
  question: z.string().optional(),
  actor: z.literal('sky'),
  runId: DecisionId,
  policyRevision: z.string(),
  outcome: z.enum(['resolved', 'recommended', 'escalated']),
  choiceId: z.string(),
  choiceLabel: z.string(),
  recommendation: z.string(),
  rationale: z.string(),
  confidence: z.number().min(0).max(1),
  options: DecisionAssessmentSchema.shape.options,
  evidence: z.array(EvidenceSchema.extend({ version: z.string() })),
  assumptions: z.array(DecisionAssumptionSchema),
  stakeholderEvidence: z.array(EvidenceSchema.extend({ stakeholderId: DecisionId, version: z.string() })),
  risks: z.array(z.string()),
  contradictions: z.array(z.string()),
  reasons: z.array(z.string()),
})
export const DecisionResolutionSchema = DecisionRecordSchema.refine(
  (record) => record.outcome === 'resolved',
  'A resolution must have a resolved outcome.',
)

export type DecisionAssumption = z.infer<typeof DecisionAssumptionSchema>
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>
