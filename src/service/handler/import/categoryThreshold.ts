import type { MeetingCategoryReview } from '#commands/lib/prompt/Prompter.ts'

/** Below this probability the import dialog asks the person to confirm Professional vs Personal. */
export const CATEGORY_CONFIDENCE_THRESHOLD = 0.85

/** Filing as Personal skips the action-item review, so even a confident Personal guess needs a choice. */
export function askMeetingCategory({ guess, picked }: MeetingCategoryReview): boolean {
  return (
    !picked && Boolean(guess && (guess.category !== 'Professional' || guess.confidence < CATEGORY_CONFIDENCE_THRESHOLD))
  )
}
