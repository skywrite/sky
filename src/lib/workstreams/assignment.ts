import type { SharedSource } from '#lib/agents/collectionSources.ts'
import { hash } from '#lib/outbox/files.ts'
import type { draftAssignment, WorkstreamReview } from './ai.ts'
import type { AssignmentChecks } from './assignmentChecks.ts'
import { WorkstreamError, type Activity, type Workstream } from './types.ts'

/** Project IDs remain readable. The creation operation identifies a retried handoff from the owner. */
export const assignmentPrefix = 'agent-assignment:'
export const draftActivity = 'draft'
export function isAssignment(work: Workstream) {
  return Boolean(work.assignment && work.creationOperationId?.startsWith(assignmentPrefix))
}

// Waiting for facts and waiting for approval share an activity state. A collection update
// can answer a question, but must never replace a version already in the owner's hands.
export function awaitingEvidence(task: Activity) {
  return (
    task.state === 'waiting' &&
    !task.outboxId &&
    task.actionVerification?.outcome !== 'accepted' &&
    !task.actionVerification?.requiresExternalResult &&
    Boolean(task.waitingFor)
  )
}

// A short answer needs the question it answered. Keep agent-authored questions out of the cited sources.
export function assignmentContext(work: Workstream) {
  return {
    profile: work.assignment?.profile,
    initiativeSource: work.assignment?.initiativeSource,
    heartbeat: work.assignment?.heartbeat,
    clarifications: work.history
      .filter((entry) => entry.kind === 'revise' && entry.inReplyTo)
      .slice(-8)
      .map((entry) => ({ question: entry.inReplyTo, answer: entry.summary })),
  }
}

export function assignmentSources(work: Workstream) {
  const feedback = work.activities.find((a) => a.id === draftActivity)?.notes
  // A planner's account of an event can never corroborate its own claims.
  const assignment = work.assignment
  const primary = assignment?.initiativeSource
    ? [
        { id: 'profile', content: assignment.profile },
        ...(assignment.heartbeat ? [{ id: 'heartbeat', content: assignment.heartbeat }] : []),
      ]
    : [{ id: 'brief', content: work.intent }]
  if (assignment?.document) primary.push({ id: 'attachment', content: assignment.document.text })
  return [...primary, ...(feedback ? [{ id: 'feedback', content: feedback }] : [])].map((source) => ({
    ...source,
    version: hash(source.content),
  }))
}

/** The model receives the assigned material and can return only a draft or a question. */
export async function assignmentReview(
  work: Workstream,
  previous: { id: string; content: string; error?: string; truncated: boolean } | undefined,
  generate: typeof draftAssignment,
  signal: AbortSignal,
  sharedDocuments: SharedSource[] = [],
  checks?: AssignmentChecks,
): Promise<WorkstreamReview> {
  const activity = work.activities.find((a) => a.id === draftActivity)!
  if (previous?.error || previous?.truncated)
    throw new WorkstreamError('Restore the last draft or shorten it before requesting changes.')
  const origin = work.assignment?.initiativeSource
  const missing = origin?.startsWith('shared-') && !sharedDocuments.some((doc) => doc.id === origin)
  const result = missing
    ? {
        draft: '',
        summary: 'The original shared document is unavailable.',
        question:
          'I can’t verify the shared document that prompted this work. Please check collection access or cancel this assignment.',
      }
    : await generate(
        {
          ...assignmentContext(work),
          attachedDocument: work.assignment?.document,
          ...(sharedDocuments.length ? { sharedDocuments } : {}),
          title: work.title,
          brief: work.intent,
          due: work.due,
          feedback: activity.notes,
          outstandingQuestion: activity.waitingFor || undefined,
          previousDraft: previous?.content,
          qualityCheck: activity.actionVerification?.rationale,
        },
        signal,
        checks,
      )
  const { draft, question, summary } = result
  if (!draft && !question)
    throw new WorkstreamError('The agent returned neither a draft nor a question. Retry this assignment.')
  return {
    summary,
    understanding: summary,
    waitingFor: question,
    unknowns: question ? [question.slice(0, 800)] : [],
    artifact: draft ? { title: work.title, body: draft, activityId: draftActivity } : null,
    communication: null,
    activities: [],
    decisions: [],
    suggestions: [],
    relationships: [],
    outcomeSuggestion: '',
    subworkstreams: [],
    nextCheckMinutes: 15,
  }
}
