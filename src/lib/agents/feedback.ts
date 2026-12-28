import { z } from 'zod'
import type { AssignmentDetails } from './assignments.ts'
import { extractDurableFeedback } from './lessons.ts'

const quote = z.string().trim().min(1).max(400)
export const feedbackPlan = z.strictObject({
  scope: z.enum(['item', 'assignment', 'preference']),
  next: quote,
  answerQuote: quote.optional(),
  preferenceQuote: quote.optional(),
})
export type FeedbackInterpreter = (
  context: { title: string; brief: string; update: string; question?: string; feedback: string },
  signal: AbortSignal,
) => Promise<z.infer<typeof feedbackPlan>>

export async function interpretOwnerFeedback(
  item: AssignmentDetails,
  input: { action: 'steer' | 'revise'; feedback: string; viewAnswer?: true },
  interpret?: FeedbackInterpreter,
) {
  const sample = input.action === 'steer' ? item.preview : undefined
  const question =
    sample?.question ?? (input.action === 'revise' && item.status === 'waiting' ? item.summary : undefined)
  const feedback = input.feedback
  // Selections may include labels authored by the agent. Never learn a preference from a generated form.
  if (input.viewAnswer && (sample?.view || (!sample && item.view)))
    return {
      direction: { scope: 'item' as const, next: 'Use your selections for this result.', answered: true },
      lesson: null,
    }

  let plan: z.infer<typeof feedbackPlan> | undefined
  if (interpret) {
    try {
      const context = {
        title: item.title,
        brief: item.brief.slice(0, 2000),
        update: (sample?.summary ?? item.summary).slice(0, 1000),
        question,
        feedback,
      }
      plan = feedbackPlan.parse(await interpret(context, AbortSignal.timeout(8000)))
    } catch {
      // An unavailable model must never drop owner input or close an optional question.
    }
  }
  // Only the owner's own words can become a reusable instruction. Run even a
  // verbatim quote through the same one-off and permission filters as ordinary feedback.
  const candidate =
    plan?.scope === 'preference' && plan.preferenceQuote && feedback.includes(plan.preferenceQuote)
      ? extractDurableFeedback(plan.preferenceQuote)
      : null
  const lesson = !plan
    ? extractDurableFeedback(feedback)
    : candidate && extractDurableFeedback(feedback)?.includes(candidate)
      ? candidate
      : null
  const scope = lesson
    ? ('preference' as const)
    : plan?.scope === 'assignment' || plan?.scope === 'preference'
      ? ('assignment' as const)
      : (plan?.scope ?? ('unclassified' as const))
  const answered = question
    ? plan
      ? !!plan.answerQuote && feedback.includes(plan.answerQuote)
      : input.action === 'revise'
    : input.action === 'revise' ||
      (!sample?.view && !item.products?.length && (scope === 'item' || scope === 'unclassified'))
  return { direction: { scope, answered, next: plan?.next ?? 'Review your feedback before continuing.' }, lesson }
}
