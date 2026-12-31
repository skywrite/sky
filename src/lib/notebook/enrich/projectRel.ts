import { OPUS } from '#shared/ai/models.ts'
import stripHtmlComments from '#shared/models/Markdown/Document/_stripHtmlComments.ts'
import type { Relationship } from '#shared/models/Markdown/Document/relationships.ts'
import { loadMessageCorpus, sliceBefore, type MessageRecord } from './corpus.ts'
import type { ActivityTime, OpenProject, ProjectHistory } from './projectHistory.ts'
import { projectInstructions, type ProjectLink, projectSelection, validateProjectLinks } from './projectRelevance.ts'
import { normalizeEntityName } from './resolve.ts'
import { selectServices, type SelectServices } from './select.ts'

export type ProjectActivity = {
  at: ActivityTime
  body: string
  medium?: string
  conversation?: string
  existing?: Relationship[]
}

type Options = {
  offline?: boolean
  ask?: SelectServices['ask']
  loadCorpus?: typeof loadMessageCorpus
}

export type ProjectPreview = {
  at: string
  eligible: string[]
  existing: Relationship[]
  ineligible: Relationship[]
  proposed?: ProjectLink[]
  rejected: number
}

/** Only count earlier full days inside this opening. The corpus has day precision and no reliable intra-day order. */
function withPrior(projects: OpenProject[], activity: ProjectActivity, records: MessageRecord[]) {
  const prior = activity.conversation
    ? sliceBefore(records, activity.at.toString().slice(0, 10)).filter(
        (r) => r.to === activity.conversation && r.medium === activity.medium,
      )
    : []
  return projects.map(({ ref, intent, outcome, since }) => {
    const key = normalizeEntityName(ref)
    const priorLinks = prior.filter(
      (r) => r.date + ' 00:00' >= since && r.rel.some((link) => normalizeEntityName(link) === key),
    ).length
    return { ref, purpose: intent, success: outcome, priorLinks }
  })
}

/** Independent of named-entity extraction. Existing links are held out until comparison and are never edited. */
export async function previewProjectRel(
  history: Pick<ProjectHistory, 'openProjectsAt'>,
  activity: ProjectActivity,
  options: Options = {},
): Promise<ProjectPreview> {
  const projects = history.openProjectsAt(activity.at)
  const eligible = projects.map((p) => p.ref)
  const keys = new Set(eligible.map(normalizeEntityName))
  const existing = (activity.existing ?? []).filter((link) => /^projects\//i.test(link.ref))
  const preview: ProjectPreview = {
    at: activity.at.toString(),
    eligible,
    existing,
    ineligible: existing.filter((link) => !keys.has(normalizeEntityName(link.ref))),
    rejected: 0,
  }
  if (options.offline) return preview
  const body = stripHtmlComments(activity.body).trim()
  if (!body || !projects.length) return { ...preview, proposed: [] }

  const { records } =
    activity.conversation && activity.medium
      ? await (options.loadCorpus ?? loadMessageCorpus)([activity.medium])
      : { records: [] }
  const candidates = withPrior(projects, activity, records)
  const prompt = JSON.stringify({ at: preview.at, projects: candidates, activity: body })
  const raw = await (options.ask ?? selectServices.ask)(
    { schema: projectSelection, instructions: projectInstructions, prompt },
    OPUS,
  )
  const { links } = projectSelection.parse(raw)
  const proposed = validateProjectLinks(links, candidates, body)
  return { ...preview, proposed, rejected: links.length - proposed.length }
}
