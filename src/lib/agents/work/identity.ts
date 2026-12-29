import type { Workstream } from '#lib/workstreams/types.ts'

/** Assignment IDs remain readable. The creation operation identifies a retried handoff from the owner. */
export const assignmentPrefix = 'agent-assignment:'
export const draftActivity = 'draft'
export function isAssignment<T extends Workstream>(
  work: T,
): work is T & Required<Pick<Workstream, 'assignment' | 'sky'>> {
  return Boolean(work.assignment && work.sky && work.creationOperationId?.startsWith(assignmentPrefix))
}
