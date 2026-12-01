import type { Workstream } from './types.ts'

/** The source that points at a notebook project's overview file. */
export const PROJECT_OVERVIEW_SOURCE = 'overview'

/** The overview that describes a notebook project, relative to the notebook. Not every project folder has one. */
export function projectOverview(work: Pick<Workstream, 'project' | 'sources'>): string | null {
  if (!work.project) return null
  return work.sources.find((source) => source.id === PROJECT_OVERVIEW_SOURCE)?.path ?? null
}
