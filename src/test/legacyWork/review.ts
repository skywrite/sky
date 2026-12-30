import { wakeContext, type AgentWake } from '#lib/agents/appWake.ts'
import type { SharedSource } from '#lib/agents/collectionSources.ts'
import {
  assignmentContext,
  isHealthInvestigation,
  draftActivity,
  canCommissionMission,
} from '#lib/agents/work/assignment.ts'
import type { AssignmentChecks } from '#lib/agents/work/assignmentChecks.ts'
import { plannedTodos, progress, readyTodos, type AssignmentAnswer } from '#lib/agents/work/assignmentProgress.ts'
import { assignmentWorkspaceKey } from '#lib/agents/work/assignmentWorkspace.ts'
import { AssignmentPreview } from '#lib/agents/work/types.ts'
import { WorkstreamError, type Workstream } from '#lib/workstreams/types.ts'
import type { draftAssignment } from './draft.ts'

export function workAppWakes(wakes: AgentWake[], work: Workstream) {
  if (!wakes.length || !work.assignment || isHealthInvestigation(work) || !canCommissionMission(work)) return []
  const workspace = assignmentWorkspaceKey(work.id, work.assignment.requestHash)
  return wakes.filter((wake) => wake.workId === work.id && wake.workspace === workspace)
}

/** Progress stays in this assignment. Only a final deliverable goes to the independent checker. */
export async function assignmentReview(
  work: Workstream,
  previous: { id: string; content: string; error?: string; truncated: boolean } | undefined,
  generate: typeof draftAssignment,
  signal: AbortSignal,
  sharedDocuments: SharedSource[] = [],
  checks?: AssignmentChecks,
  lessons = '',
  newFeedback = false,
  appWakes: AgentWake[] = [],
) {
  const activity = work.activities.find((a) => a.id === draftActivity)!
  const last = work.history.at(-1)
  const recheck = last?.kind === 'recheck' && last.actor === 'sky' ? last : undefined
  if (previous?.error || previous?.truncated)
    throw new WorkstreamError('Restore the last draft or shorten it before requesting changes.')
  const origin = work.assignment?.initiativeSource
  const missing = origin?.startsWith('shared-') && !sharedDocuments.some((doc) => doc.id === origin)
  const collectionDocuments = sharedDocuments.filter((doc) => !doc.id.startsWith('msg-'))
  const incomingMessages = sharedDocuments.filter((doc) => doc.id.startsWith('msg-'))
  const result: AssignmentAnswer = missing
    ? {
        draft: '',
        summary: 'The original shared document is unavailable.',
        question:
          'I can’t verify the shared document that prompted this work. Please check collection access or cancel this assignment.',
      }
    : await generate(
        {
          ...assignmentContext(work, checks?.workPolicy),
          assignmentId: work.id,
          progress: work.assignment?.progress,
          assignmentTodos: plannedTodos(work),
          attachedDocument: work.assignment?.document,
          ...(collectionDocuments.length ? { sharedDocuments: collectionDocuments } : {}),
          ...(incomingMessages.length ? { incomingMessages } : {}),
          title: work.title,
          brief: work.intent,
          due: work.due,
          feedback: activity.notes,
          newFeedback,
          ...wakeContext(appWakes),
          outstandingQuestion: activity.waitingFor || recheck?.inReplyTo,
          recheck: recheck?.summary,
          previousDraft: previous?.content,
          qualityCheck: activity.actionVerification?.rationale,
          ...(lessons ? { lessons } : {}),
        },
        signal,
        checks,
      )
  const { summary } = result
  if (!isHealthInvestigation(work) && readyTodos(work, result.todos, checks?.actions?.pending).length) {
    if (result.question && !result.progress)
      result.progress = { notes: 'Keep this question open. Continue the ready assignment to-dos.' }
    if (result.progress?.waitForAction) {
      delete result.progress.waitForAction
      delete result.progress.resumeInMinutes
    }
  }
  if (result.progress && isHealthInvestigation(work))
    throw new WorkstreamError('Health investigations cannot save assignment progress.')
  // A question with a next step is a checkpoint. Its partial report can never enter the
  // approval path, and its question cannot set waitingFor or prevent a scheduled run.
  const preview =
    result.progress && (result.draft || result.question || result.view)
      ? AssignmentPreview.parse({
          summary,
          ...(result.app && { app: result.app }),
          category: result.question ? result.category : undefined,
          question: result.question || undefined,
          report: result.draft || undefined,
          ...(result.view ? { view: result.view } : {}),
        })
      : undefined
  const draft = preview ? '' : result.draft
  const question = preview ? '' : result.question
  if (!draft && !question && !result.progress)
    throw new WorkstreamError(
      'The agent stopped without saving progress, a draft or a question. Retry this assignment.',
    )
  return {
    deliveredWakes: missing ? [] : appWakes,
    preview,
    view: preview ? undefined : result.view,
    progress: result.progress && progress.parse(result.progress),
    todos: result.todos,
    summary,
    waitingFor: question,
    app: question ? result.app : undefined,
    category: question ? result.category : undefined,
    resource: question ? result.resource : undefined,
    unknowns: question ? [question.slice(0, 800)] : [],
    artifact: draft ? { title: work.title, body: draft, activityId: draftActivity } : null,
  }
}
