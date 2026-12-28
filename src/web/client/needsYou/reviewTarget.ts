import type { AssignmentDetails } from '#lib/agents/assignments.ts'
import type { DialogProps } from './dialog.ts'

/** The review shown in the list and the one opened in the dialog must refer to the same view. */
export function reviewTarget(details: AssignmentDetails | null, status: DialogProps<'assignment'>['need']['status']) {
  return details?.preview?.view && details.steeringRevision && (status === 'invitation' || !details.view)
    ? { revision: details.steeringRevision, preview: true, view: details.preview.view }
    : details?.view
      ? { revision: details.revision, preview: false, view: details.view }
      : null
}
