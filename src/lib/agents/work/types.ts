import { z } from 'zod'
import { modelFailure } from '#lib/agents/inference/rejection.ts'
import { ProductList } from '#lib/agents/productReview.ts'
import { AssignmentView, RequestApp } from '#lib/views/schema.ts'
import { Id, WorkDate } from '#lib/workstreams/recordFields.ts'
import type { Workstream, WorkstreamRecord } from '#lib/workstreams/types.ts'
import { questionCategories } from '#universal/agentRequests.ts'
import type { AssignmentSettings } from './schema.ts'

// A sample is visible during a run. It never becomes a draft, a decision or evidence of completion.
export const AssignmentPreview = z.strictObject({
  category: z.enum(questionCategories).optional(),
  app: RequestApp.optional().describe(
    'Open a live app from this work. Optional focus identifies a screen or item. Omit view when using app.',
  ),
  summary: z.string().trim().min(1).max(1200),
  question: z.string().trim().min(1).max(1000).optional(),
  report: z
    .string()
    .trim()
    .min(1)
    .max(24000)
    .optional()
    .describe('Optional partial results in Markdown, including the product table for linked photos.'),
  view: AssignmentView.optional().describe(
    'Optional interactive React view (TSX importing only react and @sky/view) rendered in Needs You and Work.',
  ),
})
export type AssignmentPreview = z.infer<typeof AssignmentPreview>

export const RunSchema = z
  .object({
    id: Id,
    workstreamId: Id,
    status: z.enum(['running', 'completed', 'failed', 'interrupted', 'nothing']),
    trigger: z.enum(['manual', 'scheduled', 'context']),
    started: z.string(),
    day: WorkDate.optional(),
    finished: z.string().optional(),
    summary: z.string().default(''),
    preview: AssignmentPreview.optional(),
    modelFailure: modelFailure.optional(),
    toolFailures: z.record(z.string().regex(/^[a-z_]{1,64}$/), z.number().int().positive()).optional(),
    terminalFailed: z.boolean().optional(),
    terminalVerified: z.boolean().optional(),
    interruptedJob: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    verifiedMissions: z
      .array(
        z.object({
          job: z.string().regex(/^[a-f0-9]{64}$/),
          tools: z.array(z.string().regex(/^[a-z_]{1,64}$/)),
        }),
      )
      .optional(),
    workProgress: z.enum(['deliverable', 'action', 'todo']).optional(),
    progressDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    samples: z
      .array(z.object({ preview: AssignmentPreview, products: ProductList.optional(), at: z.string().optional() }))
      .optional(),
    error: z.string().optional(),
    artifactIds: z.array(Id).default([]),
  })
  .passthrough()

export type AssignmentRecord = WorkstreamRecord & Required<Pick<Workstream, 'assignment' | 'sky'>>
export type AssignmentRun = z.infer<typeof RunSchema>
export type AssignmentGrant = Pick<
  AssignmentSettings,
  'mode' | 'instruction' | 'reviewEveryHours' | 'maxRunsPerDay' | 'maxRunsTotal' | 'decisionPolicies' | 'actionPolicies'
> & { revision: string; migratedFrom?: string }
