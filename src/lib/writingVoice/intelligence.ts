import { generateText, Output } from 'ai'
import { z } from 'zod'
import type { ResolvedModel } from '#shared/ai/models.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { generateDraft } from './generateDraft.ts'
import { writingVoiceModel } from './model.ts'
import {
  CompactionSchema,
  LessonSchema,
  OrganizeRulesSchema,
  QuestionSchema,
  SeedRulesSchema,
  type VoiceCompaction,
  type VoiceDraftInput,
  type VoiceEdit,
  type VoiceLesson,
  type VoiceOrganizePlan,
  type VoiceQuestion,
  type VoiceSeedRules,
  type WrittenText,
} from './types.ts'

export interface VoiceIntelligence {
  draft: (
    input: VoiceDraftInput & {
      recipientPriorities?: string
      rules: string
      lessons: VoiceLesson[]
      examples: VoiceEdit[]
    },
    signal?: AbortSignal,
  ) => Promise<WrittenText>
  question: (edit: VoiceEdit) => Promise<VoiceQuestion>
  learn: (edit: VoiceEdit) => Promise<VoiceLesson>
  compact: (rules: string, edits: VoiceEdit[]) => Promise<VoiceCompaction>
  seed?: (rules: string, samples: readonly { medium: string; text: string }[]) => Promise<VoiceSeedRules>
  organize?: (rules: string) => Promise<VoiceOrganizePlan>
}

const PROMPTS = {
  draft: new URL('./prompts/draft.prompt.md', import.meta.url).pathname,
  question: new URL('./prompts/question.prompt.md', import.meta.url).pathname,
  learn: new URL('./prompts/learn.prompt.md', import.meta.url).pathname,
  compact: new URL('./prompts/compact.prompt.md', import.meta.url).pathname,
  seed: new URL('./prompts/seed.prompt.md', import.meta.url).pathname,
  organize: new URL('./prompts/organize.prompt.md', import.meta.url).pathname,
}

async function voicePrompt(kind: keyof typeof PROMPTS, input: unknown) {
  const file = PROMPTS[kind]
  return {
    instructions: `You are ${toolDisplayName('me_voice')}, the notebook owner's drafting agent.\n\n${renderPromptFile(await readPromptFile(file), file, {}).output}`,
    prompt: JSON.stringify(input),
  }
}

export function createVoiceIntelligence(model: () => ResolvedModel = writingVoiceModel): VoiceIntelligence {
  async function ask<T>(
    kind: Exclude<keyof typeof PROMPTS, 'draft'>,
    schema: z.ZodType<T>,
    input: unknown,
  ): Promise<T> {
    const result = await generateText({
      ...model(),
      output: Output.object({ schema }),
      abortSignal: AbortSignal.timeout(120_000),
      ...(await voicePrompt(kind, input)),
    })
    return result.output
  }
  return {
    draft: async (input, signal) => generateDraft(model(), await voicePrompt('draft', input), signal),
    question: (edit) => ask('question', QuestionSchema, edit),
    learn: (edit) => ask('learn', LessonSchema, edit),
    compact: (rules, examples) => ask('compact', CompactionSchema, { rules, examples }),
    seed: (rules, samples) => ask('seed', SeedRulesSchema, { rules, samples }),
    organize: (rules) => ask('organize', OrganizeRulesSchema, { rules }),
  }
}
