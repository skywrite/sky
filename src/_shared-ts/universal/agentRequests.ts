// A label describes the owner's role. Only the originating system can authorize an action.
export const requestLabels = {
  decision: 'Decision',
  question: 'Question',
  approval: 'Approval',
  problem: 'Problem',
  improvement: 'Improvement',
} as const
export type RequestCategory = keyof typeof requestLabels
export const questionCategories = ['decision', 'question', 'problem'] as const
export type QuestionCategory = (typeof questionCategories)[number]
