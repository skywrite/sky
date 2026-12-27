import { z } from 'zod'
import type { CommandEntry } from '#commands/all/cli/_commandsManifest.ts'

export type AutomationCommand = Pick<CommandEntry, 'name' | 'description' | 'flags'> & {
  source: 'core' | 'local' | 'global'
}

export const AutomationCommandStepSchema = z.object({
  run: z.string().trim().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
})

export const AutomationSetupSchema = z
  .object({
    commands: z.array(AutomationCommandStepSchema).min(1).max(50),
    name: z.string().trim().optional(),
    template: z.string().optional(),
    onFailure: z.enum(['continue', 'stop']).optional(),
    at: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
    every: z.string().optional(),
    tz: z.string().optional(),
    until: z.string().optional(),
    brief: z.string().optional(),
    revise: z.string().optional(),
  })
  .strict()

/** Unfinished drafts may temporarily have an empty command list while editing. */
export const AutomationDraftSetupSchema = AutomationSetupSchema.extend({
  commands: z.array(AutomationCommandStepSchema).max(50),
})

export type AutomationSetup = z.infer<typeof AutomationSetupSchema>

export const argumentKey = (name: string): string =>
  name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())

export const MAX_AUTOMATION_ANSWERS = 12

export const AutomationCapabilityGapSchema = z
  .object({
    kind: z.enum(['missing-command', 'missing-argument', 'missing-connection', 'unsupported-schedule', 'permission']),
    summary: z.string().trim().min(1).max(200),
    detail: z.string().trim().min(1).max(600),
    command: z.string().trim().max(120).optional(),
    connection: z.string().trim().max(120).optional(),
  })
  .strict()
export type AutomationCapabilityGap = z.infer<typeof AutomationCapabilityGapSchema>

export const RelatedRoutineSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    trigger: z.string().trim().min(1).max(200),
    frame: z.string().trim().min(1).max(120),
    state: z.enum(['active', 'paused', 'expired']),
    brief: z.string().trim().max(400),
    overlap: z.string().trim().min(1).max(280),
  })
  .strict()
export type RelatedRoutine = z.infer<typeof RelatedRoutineSchema>

export const AutomationSetupChoiceSchema = z
  .object({
    value: z.string().trim().min(1).max(160),
    label: z.string().trim().min(1).max(160),
  })
  .strict()

export const AutomationSetupQuestionSchema = z
  .object({
    field: z.enum(['schedule', 'command', 'arguments', 'sources', 'overlap', 'scope', 'followup']),
    prompt: z.string().trim().min(1).max(300),
    choices: z.array(AutomationSetupChoiceSchema).max(4).default([]),
    multiple: z.boolean().optional(),
  })
  .strict()
export type AutomationSetupQuestion = z.infer<typeof AutomationSetupQuestionSchema>

export const AutomationSourcesSchema = z
  .object({
    include: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
    exclude: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
    setupOnly: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  })
  .strict()
export type AutomationSources = z.infer<typeof AutomationSourcesSchema>

export const AutomationAnswerSchema = z
  .object({
    field: z.string().trim().max(60).optional(),
    question: z.string().trim().min(1).max(300),
    reply: z.string().trim().max(1000).optional(),
    answer: z.string().trim().min(1).max(4000),
  })
  .strict()
export type AutomationAnswer = z.infer<typeof AutomationAnswerSchema>

export const AutomationProposalSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    contents: z.string().min(1).max(50000),
    run: z.string().trim().min(1).max(400),
    commands: z.array(AutomationCommandStepSchema).min(1).max(50),
    trigger: z.string().trim().min(1).max(300),
    frame: z.string().trim().min(1).max(120),
    brief: z.string().max(10000),
    revised: z.boolean(),
    args: z.record(z.string(), z.unknown()).optional(),
    until: z.string().optional(),
    setup: AutomationSetupSchema,
  })
  .strict()
export type AutomationProposal = z.infer<typeof AutomationProposalSchema>

export const AutomationProposalVersionSchema = AutomationProposalSchema.extend({
  draftRevision: z.number().int().nonnegative(),
  savedAt: z.string().max(80).default(''),
})
export type AutomationProposalVersion = z.infer<typeof AutomationProposalVersionSchema>

export const AutomationDestinationSchema = z.enum(['automation', 'agent', 'chat'])
export type AutomationDestination = z.infer<typeof AutomationDestinationSchema>

export const AutomationSetupRequestSchema = z
  .object({
    request: z.string().trim().min(1).max(20000),
    revise: z.string().trim().min(1).max(120).optional(),
    answers: z.array(AutomationAnswerSchema).max(MAX_AUTOMATION_ANSWERS).default([]),
    sources: AutomationSourcesSchema.default({ include: [], exclude: [], setupOnly: [] }),
    currentSetup: AutomationSetupSchema.optional(),
    edited: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
    corrections: z.record(z.string(), z.string().max(1000)).optional(),
    finish: z.boolean().optional(),
  })
  .strict()
export type AutomationSetupRequest = z.infer<typeof AutomationSetupRequestSchema>

export const AutomationSetupResponseSchema = z
  .object({
    destination: AutomationDestinationSchema,
    destinationReason: z.string().trim().max(400).optional(),
    understanding: z.string().trim().max(600),
    reply: z.string().trim().max(1200),
    proposal: AutomationProposalSchema.nullable(),
    gaps: z.array(AutomationCapabilityGapSchema).max(12),
    related: z.array(RelatedRoutineSchema).max(8),
    question: AutomationSetupQuestionSchema.nullable(),
    ready: z.boolean(),
  })
  .strict()
export type AutomationSetupResponse = z.infer<typeof AutomationSetupResponseSchema>

export interface ExistingAutomationSummary {
  name: string
  run: string
  commands: { run: string; args: Record<string, unknown> }[]
  trigger: string
  frame: string
  state: 'active' | 'paused' | 'expired'
  brief: string
}

export interface AvailableConnection {
  id: string
  label: string
  connected: boolean
  detail?: string
}
