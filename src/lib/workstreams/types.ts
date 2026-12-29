import { z } from 'zod'
import { ActionVerificationSchema, RequiredEffect } from '#lib/agents/work/actionOutcome.ts'
import { AssignmentSettings, AssignmentState } from '#lib/agents/work/schema.ts'
import { questionCategories } from '#universal/agentRequests.ts'
import type { WorkstreamColor } from './colors.ts'
import { CoordinationProposalSchema } from './coordination.ts'
import { DecisionAssumptionSchema, DecisionRecordSchema, DecisionResolutionSchema } from './decisionPolicy.ts'
import { Id, WorkDate } from './recordFields.ts'

export { Id } from './recordFields.ts'

export const CreationOperationId = z.string().trim().min(1).max(256)
export const ActivityState = z.enum(['proposed', 'ready', 'running', 'waiting', 'done', 'canceled'])
export const Lifecycle = z.enum(['proposed', 'active', 'paused', 'completed', 'canceled'])
export const RelationshipKind = z.enum(['related', 'contributes', 'part-of', 'prerequisite'])

export const ParticipationSchema = z
  .object({
    day: WorkDate,
    title: z.string(),
    state: ActivityState,
    reportedAt: z.string().optional(),
    operationId: z.string().optional(),
    removed: z.boolean().optional(),
  })
  .passthrough()

const agentKey = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(80)
export type PinnedProjectSource = { title: string; revision: string; edition: string; text: string; partial: boolean }
export const DecisionBasis = z.object({
  rationale: z.string().trim().max(5000),
  citations: z
    .array(
      z.object({
        collection: z.string().min(1).max(240),
        version: z.string().regex(/^[a-f0-9]{64}$/),
        source: z.string().regex(/^[a-f0-9]{64}$/),
        revision: z.string().regex(/^[a-f0-9]{64}$/),
        title: z.string().max(1000),
      }),
    )
    .max(100),
})
export const ActivitySchema = z
  .object({
    id: Id,
    title: z.string().min(1).max(500),
    kind: z.enum(['action', 'decision', 'report']).default('action'),
    state: ActivityState.default('ready'),
    executor: z.enum(['human', 'sky']).default('human'),
    assignmentTodo: z.literal(true).optional(),
    assignmentEffect: RequiredEffect.optional(),
    assignmentWait: z.string().max(160).optional(),
    outcome: z.string().default(''),
    notes: z.string().default(''),
    result: z.string().default(''),
    recommendation: z.string().default(''),
    resolvedOn: WorkDate.optional(),
    decisionBasis: DecisionBasis.optional(),
    inputs: z.array(DecisionBasis).optional(),
    agentTask: z
      .object({
        key: agentKey,
        name: z.string().min(1).max(200),
        requestId: z.uuid(),
        title: z.string().trim().min(1).max(160),
        brief: z.string().trim().min(1).max(12000),
        due: WorkDate.optional(),
        workId: Id.optional(),
      })
      .optional(),
    decisionAssumptions: z.array(DecisionAssumptionSchema).optional(),
    decisionAnalysis: DecisionRecordSchema.optional(),
    decisionResolution: DecisionResolutionSchema.optional(),
    decisionHistory: z.array(DecisionRecordSchema).optional(),
    actionVerification: ActionVerificationSchema.optional(),
    waitingFor: z.string().default(''),
    start: WorkDate.optional(),
    end: WorkDate.optional(),
    due: WorkDate.optional(),
    person: z.string().optional(),
    decisionPath: z.string().optional(),
    subworkstreamId: Id.optional(),
    outboxId: z.string().optional(),
    artifactIds: z.array(Id).default([]),
    requires: z.array(z.object({ workstreamId: Id, activityId: Id, result: z.string().default('') })).default([]),
    participation: z.array(ParticipationSchema).default([]),
  })
  .passthrough()

export const SourceSchema = z
  .object({
    id: Id,
    path: z.string().min(1).max(2000),
    label: z.string().default(''),
    sensitive: z.boolean().default(false),
    stakeholderIds: z.array(Id).optional(),
  })
  .passthrough()

export const ReportingSchema = z
  .object({
    id: Id,
    audience: z.string().min(1).max(500),
    medium: z.enum(['email', 'slack', 'document', 'other']).default('document'),
    destination: z.string().default(''),
    cadenceDays: z.number().int().min(1).max(365).default(7),
    instructions: z.string().default(''),
    detail: z.enum(['summary', 'operational']).default('summary'),
    allowSensitive: z.boolean().default(false),
    permittedSourceIds: z.array(Id).default([]),
    artifacts: z.array(z.string()).default([]),
    attachments: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          url: z
            .string()
            .url()
            .refine((value) => new URL(value).protocol === 'https:', 'Use an HTTPS artifact link.'),
        }),
      )
      .optional(),
    nextDueAt: z.string().optional(),
    lastPreparedAt: z.string().optional(),
  })
  .passthrough()

export const ArtifactSchema = z
  .object({
    id: Id,
    title: z.string(),
    path: z.string(),
    created: z.string(),
    activityId: Id.optional(),
    reportingId: Id.optional(),
    kind: z.enum(['draft', 'report', 'research', 'other']).default('draft'),
  })
  .passthrough()

export const HistorySchema = z
  .object({
    id: Id,
    at: z.string(),
    actor: z.enum(['human', 'sky']),
    kind: z.string(),
    summary: z.string(),
    inReplyTo: z.string().optional(),
    // A short label for the request this owner action settled. A reply can also contain the entire report.
    requestTitle: z.string().max(240).optional(),
    keepQuestion: z.boolean().optional(),
    feedback: z
      .object({
        scope: z.enum(['item', 'assignment', 'preference', 'unclassified']),
        next: z.string().max(400),
        answered: z.boolean(),
      })
      .optional(),
    heldCategory: z.enum(questionCategories).optional(),
    requestChange: z
      .object({
        id: z.string(),
        category: z.enum(questionCategories),
        action: z.enum(['classify', 'revise', 'resolve', 'withdraw', 'consolidate']),
        question: z.string().optional(),
        into: z.string().optional(),
        source: z.string().optional(),
        quote: z.string().optional(),
      })
      .optional(),
    invitation: z.string().optional(),
    resolved: z.boolean().optional(),
    proposalOnly: z.boolean().optional(),
    recoveryKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    retryOf: Id.optional(),
    selection: z.object({ index: z.number().int().nonnegative(), choice: z.enum(['pass', 'research']) }).optional(),
    activityId: Id.optional(),
    operationId: z.string().optional(),
  })
  .passthrough()

export const WorkstreamSchema = z
  .object({
    id: Id,
    title: z.string().min(1).max(200),
    intent: z.string().default(''),
    outcome: z.string().default(''),
    understanding: z.string().default(''),
    unknowns: z.array(z.string()).default([]),
    proposals: z
      .array(
        z.object({
          id: Id,
          kind: z.enum(['outcome', 'subworkstream', 'relation', 'suggestion', 'coordination']),
          title: z.string(),
          reason: z.string(),
          targetId: Id.optional(),
          relationKind: RelationshipKind.optional(),
          activityId: Id.optional(),
          requiredActivityId: Id.optional(),
          requiredResult: z.string().max(2400).optional(),
          outcome: z.string().optional(),
          coordination: CoordinationProposalSchema.optional(),
        }),
      )
      .default([]),
    notes: z.string().default(''),
    state: Lifecycle.default('active'),
    created: z.string(),
    updated: z.string(),
    creationOperationId: CreationOperationId.optional(),
    assignment: AssignmentState.optional(),
    deletion: z.object({ id: Id, at: z.string(), previousRevision: z.string() }).optional(),
    parentId: Id.optional(),
    /** Stable folder name in notebook references, independent of a web project's display title. */
    project: z.string().trim().min(1).max(200).optional(),
    /** Where that folder is now, relative to the notebook. It moves when the project is paused or closed. */
    projectFolder: z.string().min(1).max(2000).optional(),
    /** Content hash of an overview authored in Projects. Used for checked edits to its sections. */
    overviewRevision: z.string().optional(),
    start: WorkDate.optional(),
    due: WorkDate.optional(),
    activities: z.array(ActivitySchema).default([]),
    sources: z.array(SourceSchema).default([]),
    relations: z
      .array(
        z.object({
          targetId: Id,
          kind: z.enum(['related', 'contributes']).default('related'),
          reason: z.string().default(''),
        }),
      )
      .default([]),
    goals: z
      .array(
        z.object({
          id: Id,
          title: z.string().trim().min(1).max(500),
          done: z.boolean().default(false),
          evidence: z.string().trim().max(2400).default(''),
        }),
      )
      .max(100)
      .optional(),
    team: z
      .array(
        z.object({
          key: agentKey,
          name: z.string().trim().min(1).max(200),
          role: z.enum(['lead', 'contributor', 'reviewer']),
        }),
      )
      .max(100)
      .refine(
        (members) =>
          members.filter((m) => m.role === 'lead').length <= 1 &&
          new Set(members.map((m) => m.key)).size === members.length,
      )
      .optional(),
    stakeholders: z
      .array(z.object({ id: Id, name: z.string(), role: z.string().default(''), contact: z.string().default('') }))
      .default([]),
    metrics: z
      .array(
        z.object({
          id: Id,
          name: z.string(),
          target: z.string().default(''),
          current: z.string().default(''),
          unit: z.string().default(''),
        }),
      )
      .default([]),
    reporting: z.array(ReportingSchema).default([]),
    artifacts: z.array(ArtifactSchema).default([]),
    history: z.array(HistorySchema).default([]),
    sky: AssignmentSettings.optional(),
  })
  .passthrough()

export type Workstream = z.infer<typeof WorkstreamSchema>
export type WorkstreamRecord = Workstream & { revision: string; path: string }
export type WorkstreamDeletionReceipt = { id: string; title: string; revision: string; purging?: boolean }
export type Activity = z.infer<typeof ActivitySchema>
export type Participation = z.infer<typeof ParticipationSchema>
export type WorkstreamSource = z.infer<typeof SourceSchema>
export type Reporting = z.infer<typeof ReportingSchema>
export type Artifact = z.infer<typeof ArtifactSchema>
export type WorkstreamReport = {
  items: WorkstreamRecord[]
  deleted?: WorkstreamDeletionReceipt[]
  errors: { path: string; message: string }[]
  today: string
  layout: Record<string, { x: number; y: number; order?: number; color?: WorkstreamColor }>
}

export class WorkstreamError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 503 = 400,
    /** No model answered. Nothing is wrong with the work, and a later attempt can succeed. */
    readonly isRetryable = false,
  ) {
    super(message)
    this.name = 'WorkstreamError'
  }
}
