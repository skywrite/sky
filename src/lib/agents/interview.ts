import { z } from 'zod'

// Only words the owner submitted may go to the interviewer. A draft has no setup or access fields.
const sentence = z.string().trim().min(1)
export const maxExchanges = 8
export const interviewRequest = z.strictObject({
  description: sentence.max(4000),
  exchanges: z.array(z.strictObject({ question: sentence.max(300), answer: sentence.max(2000) })).max(maxExchanges),
  finish: z.boolean(),
})
export type InterviewRequest = z.infer<typeof interviewRequest>

export const portraitSubject = z.enum(['man', 'woman', 'unspecified'])
// Previously generated setup revisions must remain readable, including immutable transcripts.
export const savedSubject = portraitSubject.or(z.literal('androgynous'))

// These are hints for the owner's setup UI. The model never supplies a path, a grant or an access mode.
export const resources = z.array(
  z.enum([
    'folder',
    'subfolders',
    'mkdir',
    'move',
    'create',
    'modify',
    'trash',
    'collections',
    'calendars',
    'datasets',
    'accounts',
    'repository',
    'purchasing',
  ]),
)
export type ResourceNeed = z.infer<typeof resources>[number]
export const proposal = z.strictObject({
  // A blank name leaves the choice to the identity prompt.
  name: z.string().trim().max(40),
  role: sentence.max(80),
  outcome: sentence.max(1000),
  responsibilities: sentence.max(2600),
  success: sentence.max(2200),
  // Empty when the owner has no role-specific instructions beyond the review controls.
  approach: z.string().trim().max(1200),
  personality: sentence.max(1200),
})
export type Proposal = z.infer<typeof proposal>
// These are decisions about this particular role. A single answer may settle several.
export const progress = z.strictObject({
  settled: z.array(z.strictObject({ label: sentence.max(70), detail: sentence.max(350) })).max(12),
  current: z.string().trim().max(70),
  remaining: z.array(sentence.max(70)).max(4),
})
export const interviewReply = z.strictObject({
  brief: proposal,
  portraitSubject: savedSubject.optional(),
  resources: resources.max(13).optional(),
  destination: z.enum(['agent', 'automation', 'chat']),
  reflection: sentence.max(500),
  question: z.string().trim().max(300),
  choices: z.array(sentence.max(160)).max(4),
  multiple: z.boolean(),
  // Saved interviews from before the progress panel have no topics.
  progress: progress.optional(),
})
export type InterviewReply = z.infer<typeof interviewReply>

// Free text is always available alongside the suggested answers.
export const suggestedAnswers = (choices: string[]) =>
  [
    ...new Set(
      choices
        .map((s) => s.trim())
        .filter(
          (s) =>
            s &&
            s.length <= 160 &&
            !/^(?:other(?:\s*[,.:;—–\-(/…]|\s*$)|something else\b|(?:i[’']ll|let me) (?:describe|write|type|explain)\b|write (?:my|your) own\b)/i.test(
              s,
            ),
        ),
    ),
  ].slice(0, 4)

// The model suggests content. It cannot insist on another question, or answer one on the owner's behalf.
export function nextReply(input: InterviewRequest, reply: InterviewReply): InterviewReply {
  const repeated = input.exchanges.some(({ question }) => question.toLowerCase() === reply.question.toLowerCase())
  const done = input.finish || input.exchanges.length >= maxExchanges || repeated
  const destination = done ? 'agent' : reply.destination
  const question = done || destination !== 'agent' ? '' : reply.question
  const choices = question ? suggestedAnswers(reply.choices) : []
  const result = { ...reply, destination, question, choices, multiple: choices.length > 0 && reply.multiple }
  if (result.progress && !question) result.progress = { ...result.progress, current: '', remaining: [] }
  return result
}
