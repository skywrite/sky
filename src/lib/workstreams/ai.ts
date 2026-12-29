import { generateText } from 'ai'
import { z } from 'zod'
import { getProfile, resolveProfile } from '#shared/ai/models.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { CoordinationProposalSchema, groundCoordination } from './coordination.ts'
import { Id, RelationshipKind } from './types.ts'

const ActivityProposalSchema = z.object({
  title: z.string().min(1).max(240),
  description: z.string().max(2400),
})
const DecisionProposalSchema = z.object({
  question: z.string().min(1).max(500),
  context: z.string().max(2400),
  recommendation: z.string().max(2400),
})
const RelationshipProposalSchema = z.object({
  workstreamId: z.string().max(100),
  kind: z.enum([...RelationshipKind.options, 'child']),
  reason: z.string().max(1000),
  activityId: Id.optional(),
  requiredActivityId: Id.optional(),
  requiredResult: z.string().max(2400).optional(),
})

export const WorkstreamDraftSchema = z.object({
  title: z.string().min(1).max(160),
  outcome: z.string().min(1).max(2400),
  understanding: z.string().max(6000),
  unknowns: z.array(z.string().max(800)).max(8),
  activities: z.array(ActivityProposalSchema).max(2),
  decisions: z.array(DecisionProposalSchema).max(2),
  coordination: CoordinationProposalSchema.optional(),
  relationships: z.array(RelationshipProposalSchema).max(6),
  suggestions: z.array(z.string().max(1000)).max(6),
  subworkstreams: z
    .array(z.object({ title: z.string().min(1).max(200), outcome: z.string().max(2400), reason: z.string().max(1200) }))
    .max(2),
})

export type WorkstreamDraft = z.infer<typeof WorkstreamDraftSchema>
export type WorkstreamAIContext = Record<string, unknown>

async function draftInstructions(): Promise<string> {
  const file = new URL('./prompts/draft.prompt.md', import.meta.url).pathname
  return renderPromptFile(await readPromptFile(file), file, {}).output
}

/** Reuses Sky's configured models, prompt overrides, usage accounting, and provider middleware. */
export async function draftWorkstream(context: WorkstreamAIContext): Promise<WorkstreamDraft> {
  const profile = getProfile('default-cerebras-qwen-3.8')
  // Keep capture quick without changing the shared profile or an explicit provider/model override.
  const captureProfile =
    profile.provider === 'cerebras' && profile.model === 'qwen-3.8-27b'
      ? { ...profile, options: { ...profile.options, reasoningEffort: 'none' as const } }
      : profile
  const result = await generateText({
    ...resolveProfile(captureProfile, { maxRetries: 0, maxOutputTokens: 6000 }),
    instructions: `${await draftInstructions()}\n\nReturn exactly one JSON object matching this schema, without Markdown fences or prose outside the object.\n${JSON.stringify(z.toJSONSchema(WorkstreamDraftSchema, { target: 'draft-07' }))}`,
    prompt: JSON.stringify(context),
    abortSignal: AbortSignal.timeout(60_000),
  })
  const draft = WorkstreamDraftSchema.parse(JSON.parse(result.text.trim()))
  if (draft.coordination) draft.coordination = groundCoordination(draft.coordination, context)
  return draft
}
