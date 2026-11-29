import type { ReflectionQuestion } from './types.ts'

/** A dismissed cursor moves forward in its reflection, or back to the last remaining prompt. */
export function availableQuestion(questions: ReflectionQuestion[], preferred?: string | null) {
  const index = questions.findIndex((question) => question.id === preferred)
  return (
    questions.slice(Math.max(0, index)).find((question) => !question.dismissed) ??
    questions.findLast((question) => !question.dismissed)
  )
}
