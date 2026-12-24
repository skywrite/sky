import { hash } from '#lib/outbox/files.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Ask, Reading } from './readings.ts'
import { dueFields, type LinkOf, pressing, sentence } from './rows.ts'
import type { Need } from './types.ts'

type Activity = WorkstreamRecord['activities'][number]
export interface ProjectDecision {
  project: WorkstreamRecord
  activity: Activity
}

export const projectId = ({ project, activity }: ProjectDecision): string => `project:${project.id}:${activity.id}`
const versionOf = ({ activity }: ProjectDecision): string =>
  hash(JSON.stringify([activity.title, activity.notes, activity.recommendation, activity.due ?? null]))

/** The open questions of active projects, without the ones Sky was told to settle itself. */
export function projectDecisions(projects: WorkstreamRecord[]): ProjectDecision[] {
  return projects.flatMap((project) =>
    project.state !== 'active'
      ? []
      : project.activities
          .filter(
            (activity) =>
              activity.kind === 'decision' &&
              !activity.subworkstreamId &&
              !['done', 'canceled'].includes(activity.state) &&
              (project.sky.decisionPolicies[activity.id]?.mode !== 'delegate' ||
                activity.decisionAnalysis?.outcome === 'escalated'),
          )
          .map((activity) => ({ project, activity })),
  )
}

export function askOfProject(decision: ProjectDecision): Ask {
  const { project, activity } = decision
  return {
    id: projectId(decision),
    version: versionOf(decision),
    conversation: projectId(decision),
    from: null,
    where: `Project: ${project.title}`,
    at: project.updated,
    evidence: { question: activity.title, notes: activity.notes, recommendation: activity.recommendation },
  }
}

export function projectRow(
  decision: ProjectDecision,
  reading: Reading | undefined,
  { now, linkOf }: { now: ZonedDateTime; linkOf: LinkOf },
): Need {
  const { project, activity } = decision
  const due = activity.due ?? reading?.due
  const line = reading?.line.includes('{') ? undefined : reading?.line
  return {
    id: projectId(decision),
    version: versionOf(decision),
    kind: 'decision',
    line: sentence(line ?? activity.title, { also: line ? reading?.people : [], linkOf }),
    via: 'projects',
    ...dueFields(due, now),
    urgent: pressing(due, now),
    type: 'project',
    project: project.id,
    title: project.title,
    activity: activity.id,
    revision: project.revision,
    question: activity.title,
    notes: activity.notes,
    recommendation: activity.recommendation,
    ...(reading?.answers.length ? { answers: reading.answers } : {}),
    href: `/projects/${encodeURIComponent(project.id)}?activity=${encodeURIComponent(activity.id)}`,
  }
}
