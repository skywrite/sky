import { z } from 'zod'
import { GmailReplySource } from '#lib/messaging/email.ts'
import { DraftAttachmentSchema } from '#lib/messaging/emailFiles.ts'
import { MAX_CHAT_FILES } from '#universal/ai/chatFiles.ts'
import { EFFORTS } from '#universal/ai/effort.ts'

export const MAX_WRITING_CHARS = 40_000
/** One edit of one draft: `<draft id>:<version>`. Everything Sky learns belongs to a draft's version. */
export const EditId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}:[1-9][0-9]{0,3}$/)
const Text = z.string().trim().min(1)

export const QuestionSchema = z.object({
  before: z.string().max(500),
  after: z.string().max(500),
  question: Text.max(600),
  options: z.array(Text.max(300)).length(2),
})

export const LessonSchema = z.object({
  scope: Text.max(300),
  text: Text.max(1600),
})

/** Words and the owner's change to them, from a place that kept no draft: the settings page, a terminal chat. */
export const EditInputSchema = z.object({
  source: Text.max(500),
  medium: Text.max(80),
  recipient: z.string().max(300).default(''),
  context: z.string().max(8000).default(''),
  instruction: z.string().max(4000).default(''),
  original: z.string().min(1).max(MAX_WRITING_CHARS),
  revised: z.string().min(1).max(MAX_WRITING_CHARS),
})

/**
 * One edit as the learning steps and the pages see it: the version before, the owner's version,
 * and the conversation about why. It is read from a draft's versions, never stored on its own.
 */
export const EditSchema = EditInputSchema.extend({
  id: EditId,
  created: Text,
  updated: Text,
  question: QuestionSchema.optional(),
  answer: Text.max(4000).optional(),
  lesson: LessonSchema.optional(),
  dismissed: z.boolean().optional(),
  error: z.string().optional(),
})

export const DraftInputSchema = z.object({
  meaning: Text.max(MAX_WRITING_CHARS),
  medium: Text.max(80).default('Message'),
  recipient: z.string().max(300).default(''),
  gmailReplyTo: GmailReplySource.optional().describe(
    'For a Gmail reply only. Copy account, threadId and the original message id as messageId from google_email_read.',
  ),
  attachments: z.array(DraftAttachmentSchema).max(MAX_CHAT_FILES).optional(),
  slackReplyTo: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      'For a reply in a Slack DM, group DM or channel, copy the original message permalink. Use "choose" if the message is unclear. Omit for a fresh message.',
    ),
  context: z.string().max(40_000).default(''),
  instruction: z.string().max(4000).default(''),
})

export const CompactionSchema = z.object({
  lessons: z.array(LessonSchema.extend({ examples: z.array(EditId).min(1) })).max(24),
  covered: z.array(z.object({ examples: z.array(EditId).min(1), quote: Text.max(2000) })).max(24),
})

export const SeedRulesSchema = z.object({
  rules: z.array(LessonSchema).max(8),
})

export const OrganizedRuleSchema = z.object({
  kind: z.enum(['kept', 'moved', 'tightened', 'merged']),
  text: Text.max(1600),
  changeNote: Text.max(400),
  sources: z.array(Text.max(1600)).max(12),
})

export const OrganizedSectionSchema = z.object({
  heading: Text.max(120),
  rules: z.array(OrganizedRuleSchema).min(1).max(30),
})

export const DroppedRuleSchema = z.object({
  original: Text.max(1600),
  reason: Text.max(400),
})

export const OrganizeRulesSchema = z.object({
  title: Text.max(160),
  summary: Text.max(600),
  sections: z.array(OrganizedSectionSchema).min(1).max(12),
  dropped: z.array(DroppedRuleSchema).max(20),
})

export const RulesVersionSourceSchema = z.enum(['initial', 'manual', 'learning', 'seeded', 'organized', 'restored'])

export const RulesVersionSchema = z.object({
  id: Text.max(40),
  version: z.number().int().min(1),
  created: Text,
  source: RulesVersionSourceSchema,
  title: Text.max(200),
  summary: z.string().max(800).optional(),
  highlights: z.array(Text.max(400)).max(12).optional(),
  text: z.string().max(80_000),
  revision: Text.max(128),
})

export const RulesSaveMetaSchema = z.object({
  source: RulesVersionSourceSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().trim().min(1).max(800).optional(),
  highlights: z.array(z.string().trim().min(1).max(400)).max(12).optional(),
})

export type VoiceQuestion = z.infer<typeof QuestionSchema>
export type VoiceLesson = z.infer<typeof LessonSchema>
export type VoiceEditInput = z.input<typeof EditInputSchema>
export type VoiceEdit = z.infer<typeof EditSchema>
/** `revision` names the edit's learning state, so an answer to a question that has since changed is refused. */
export type VoiceEditRecord = VoiceEdit & { revision: string }
export type VoiceDraftInput = z.input<typeof DraftInputSchema>
export const WriterModelSchema = z.object({ model: Text, effort: z.enum(EFFORTS).optional() })
export type WriterModel = z.infer<typeof WriterModelSchema>
export type WrittenText = { draft: string; agentModel?: WriterModel }
export type VoiceDraft = WrittenText & { rulesRevision: string }
export type VoiceWriter = (input: VoiceDraftInput) => Promise<VoiceDraft>
export type VoiceCompaction = z.infer<typeof CompactionSchema>
export type VoiceSeedRules = z.infer<typeof SeedRulesSchema>
export type VoiceOrganizedRule = z.infer<typeof OrganizedRuleSchema>
export type VoiceOrganizedSection = z.infer<typeof OrganizedSectionSchema>
export type VoiceDroppedRule = z.infer<typeof DroppedRuleSchema>
export type VoiceOrganizePlan = z.infer<typeof OrganizeRulesSchema>
export type VoiceOrganizePreview = VoiceOrganizePlan & {
  rulesRevision: string
  proposedText: string
}
export type VoiceRulesVersionSource = z.infer<typeof RulesVersionSourceSchema>
export type VoiceRulesVersion = z.infer<typeof RulesVersionSchema>
export type VoiceRulesSaveMeta = z.infer<typeof RulesSaveMetaSchema>
export type VoiceCompactPreview = VoiceCompaction & {
  rulesRevision: string
  editRevisions: Record<string, string>
}
/** `folding`: edits whose lessons the rules now hold, until their drafts are marked. */
export type VoiceRules = { text: string; revision: string; folding: string[] }

export class WritingVoiceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message)
    this.name = 'WritingVoiceError'
  }
}
