export const WAIT_FOR_PERSON_TOOL = 'wait_for_person'

/** The host owns the live browser and how the person reaches it. A handoff conveys no authority. */
export async function waitForBrowserStep(onNeedsYou: () => Promise<boolean>) {
  const continued = await onNeedsYou()
  return continued
    ? {
        continued: true,
        note: 'Recheck the same tab without exposing private fields. Continuing grants no permission to submit.',
      }
    : { continued: false, note: 'The person stopped the task. Report what was done and what remains.' }
}
