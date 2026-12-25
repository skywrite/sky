import { z } from 'zod'

export const CaptureHorizonSchema = z.enum(['this-week', 'few-weeks', 'few-months', 'longer-term', 'unsure'])
export type CaptureHorizon = z.infer<typeof CaptureHorizonSchema>
export const CAPTURE_HORIZON_CHOICES: { value: CaptureHorizon; label: string }[] = [
  { value: 'this-week', label: 'This week' },
  { value: 'few-weeks', label: 'A few weeks' },
  { value: 'few-months', label: 'A few months' },
  { value: 'longer-term', label: 'Longer term' },
  { value: 'unsure', label: 'Not sure' },
]
export const CaptureFieldSchema = z.enum(['timing', 'outcome', 'situation', 'followup'])
export const CaptureAnswerSchema = z.object({
  field: CaptureFieldSchema,
  question: z.string().trim().min(1).max(600),
  reply: z.string().max(2400).optional(),
  answer: z.string().trim().min(1).max(10000),
})
export const MAX_PROJECT_REPLIES = 50
export const CaptureAnswersSchema = z.array(CaptureAnswerSchema).max(MAX_PROJECT_REPLIES)
const editedList = z.array(z.string().max(500)).max(100)
const corrections = z
  .object({
    title: z.string().max(160),
    outcome: z.string().max(20000),
    understanding: z.string().max(2400),
    goals: editedList,
    actions: editedList,
    decisions: editedList,
    missing: editedList,
  })
  .partial()
export const CaptureRequestSchema = z
  .object({
    intent: z.string().trim().min(1).max(20000),
    answers: CaptureAnswersSchema.default([]),
    corrections: corrections.optional(),
    currentBrief: corrections.optional(),
    previousSources: z.array(z.string().min(1).max(2000)).max(20).optional(),
    horizon: CaptureHorizonSchema.optional(),
    documents: z
      .object({
        include: z.array(z.string().min(1).max(4096)).max(10000),
        exclude: z.array(z.string().min(1).max(4096)).max(10000),
        children: z.array(z.string().min(1).max(240)).max(200).optional(),
        searchFiles: z.boolean().optional(),
        purpose: z.string().trim().max(1200).optional(),
      })
      .optional(),
    finish: z.boolean().optional(),
  })
  .refine(
    (request) =>
      request.documents ||
      (request.answers.length <= 3 && !request.currentBrief && !request.corrections && !request.previousSources),
    'The short intake accepts up to three answers. Use the project builder to continue a conversation.',
  )
export const CaptureQuestionSchema = z.object({
  field: CaptureFieldSchema,
  prompt: z.string().trim().min(1).max(500),
  multiple: z.boolean().optional(),
  choices: z
    .array(z.object({ value: z.string().trim().min(1).max(300), label: z.string().trim().min(1).max(200) }))
    .max(5),
})
export const CaptureSourceSchema = z.object({
  id: z.string().min(1).max(160),
  path: z.string().min(1).max(2000),
  label: z.string().min(1).max(300),
  date: z.string().max(40).optional(),
  revision: z.string().optional(),
  reason: z.string().optional(),
  quote: z.string().optional(),
  selected: z.boolean().optional(),
})
const list = z.array(z.string().trim().min(1).max(500)).max(6)
export const briefFields = {
  reply: z.string().trim().max(2400).optional(),
  goals: list.optional(),
  decisions: list.optional(),
  actions: list.optional(),
  missing: list.optional(),
  purpose: z.string().trim().max(1200).optional(),
}
export const CaptureResponseSchema = z.object({
  ...briefFields,
  title: z.string().trim().min(1).max(160),
  outcome: z.string().trim().min(1).max(20000),
  suggestedTitle: z.string().trim().min(1).max(160).optional(),
  firstResult: z.string().trim().max(500).nullable().optional(),
  suggestedOutcome: z.string().trim().min(1).max(500).nullable().optional(),
  understanding: z.string().trim().max(500),
  horizon: CaptureHorizonSchema.nullable(),
  horizonLabel: z.string().max(100),
  question: CaptureQuestionSchema.nullable(),
  sources: z.array(CaptureSourceSchema).max(20),
  contextLimited: z.boolean(),
})

export type CaptureAnswer = z.infer<typeof CaptureAnswerSchema>
export type CaptureRequest = z.infer<typeof CaptureRequestSchema>
export type CaptureResponse = z.infer<typeof CaptureResponseSchema>
export type CaptureQuestion = z.infer<typeof CaptureQuestionSchema>
export type CaptureSource = z.infer<typeof CaptureSourceSchema>
