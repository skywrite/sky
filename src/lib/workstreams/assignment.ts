import type { SharedSource } from '#lib/agents/collectionSources.ts'
import { recentMessages } from '#lib/agents/deliveredMessages.ts'
import { formatLessonsPrompt, readAgentLessons } from '#lib/agents/lessons.ts'
import { productReview } from '#lib/agents/productReview.ts'
import { defaultWorkPolicy } from '#lib/agents/workPolicy.ts'
import { hash } from '#lib/outbox/files.ts'
import type { draftAssignment, WorkstreamReview } from './ai.ts'
import type { AssignmentChecks } from './assignmentChecks.ts'
import { plannedTodos, progress, readyTodos, type AssignmentAnswer } from './assignmentProgress.ts'
import type { WorkstreamStore } from './store.ts'
import {
  AssignmentPreview,
  WorkstreamError,
  type Activity,
  type SkyGrant,
  type Workstream,
  type WorkstreamRun,
} from './types.ts'

/** Project IDs remain readable. The creation operation identifies a retried handoff from the owner. */
export const assignmentPrefix = 'agent-assignment:'
export const draftActivity = 'draft'
export function isAssignment(work: Workstream) {
  return Boolean(work.assignment && work.creationOperationId?.startsWith(assignmentPrefix))
}

export function isHealthInvestigation(work: Workstream) {
  return (
    work.assignment?.initiativeSource === 'health' && work.creationOperationId?.startsWith(assignmentPrefix + 'health:')
  )
}

/** A source can trigger a private draft without authorizing the guest terminal. */
export function canCommissionMission(work: Workstream) {
  const source = work.assignment?.initiativeSource
  return (
    source === undefined ||
    source === 'profile' ||
    source === 'heartbeat' ||
    work.history.some(
      (entry) =>
        entry.actor === 'human' &&
        (entry.kind === 'approveApproach' || (entry.kind === 'revise' && !entry.proposalOnly)),
    )
  )
}

// A pre-existing read-only investigation stays read-only after an update.
export function repairIncident(work: Workstream) {
  const id = work.assignment?.repairIncident
  if (id && isHealthInvestigation(work) && work.creationOperationId === assignmentPrefix + 'health:' + id) return id
}

export function repairBaseline(work: Workstream, previous?: WorkstreamRun) {
  if (
    previous?.phase === 'awaiting_recovery' &&
    typeof previous.repairAttempts === 'number' &&
    previous.ownerAction === lastOwnerAction(work)
  )
    return previous.repairAttempts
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

export function prerequisitesMet(activity: Activity, records: Workstream[]) {
  return activity.requires.every((requirement) => {
    const parent = records.find((record) => record.id === requirement.workstreamId)
    return parent?.activities.some(
      (candidate) =>
        candidate.id === requirement.activityId &&
        (candidate.subworkstreamId
          ? records.some((child) => child.id === candidate.subworkstreamId && child.state === 'completed')
          : candidate.state === 'done'),
    )
  })
}

export const dailyEffortLimit =
  'Sky has reached today’s effort limit. Scheduled work can continue tomorrow after the daily limit resets.'

// Only the first attempt after an actual owner reply gets priority. Retries,
// automated rechecks and a restart cannot spend the same preference twice.
export function ownerFeedback(work: Workstream) {
  const last = work.history.findLast((h) => h.actor === 'human' && h.kind !== 'dismiss')
  if (last && !last.proposalOnly && ['steer', 'choose', 'revise'].includes(last.kind) && !isHealthInvestigation(work))
    return last
}

// Dismissing a different sample changes the run's ownerAction without
// superseding the instructions or entitling them to a second priority run.
export function feedbackPickup(work: Workstream, runs: WorkstreamRun[], owner: Workstream['history'][number]) {
  const actions = new Set(
    work.history
      .slice(work.history.indexOf(owner))
      .filter((h) => h.actor === 'human')
      .map((h) => h.id),
  )
  return runs.find((r) => r.status !== 'nothing' && typeof r.ownerAction === 'string' && actions.has(r.ownerAction))
}

export function pendingFeedback(work: Workstream, runs: WorkstreamRun[]) {
  const owner = ownerFeedback(work)
  return !!owner && !feedbackPickup(work, runs, owner)
}

export function assignmentBudget(grant: SkyGrant, runs: WorkstreamRun[], today: string, work?: Workstream) {
  const day = today.slice(0, 10)
  const attempted = runs.filter((run) => run.status !== 'nothing')
  const used = attempted.filter((run) => (run.day ?? run.started.slice(0, 10)) === day).length
  const limit = grant.dailyBoost?.day === day ? grant.dailyBoost.limit : grant.maxRunsPerDay
  const remaining = grant.maxRunsTotal === undefined ? Infinity : grant.maxRunsTotal - attempted.length
  // Keep the initial attempt and single-run grants useful. Only an ongoing
  // assignment reserves its last slot, inside both owner-configured ceilings.
  const reserved =
    !!work?.assignment?.progress &&
    !isHealthInvestigation(work) &&
    limit > 1 &&
    limit === grant.maxRunsPerDay &&
    used === limit - 1 &&
    !pendingFeedback(work, runs)
  return { day, used, limit, remaining, reserved }
}

/** Use the same limits and evidence gates for selection and under the project run lock. */
export function effortLimit(grant: SkyGrant, runs: WorkstreamRun[], today: string, work?: Workstream) {
  const { remaining, used, limit, reserved } = assignmentBudget(grant, runs, today, work)
  if (remaining <= 0)
    return 'Sky has reached the configured lifetime effort limit. Review its responsibility and limits to continue.'
  if (reserved || used >= limit) return dailyEffortLimit
}

/** A crash, a restart, the time limit or a model out of reach ended this attempt. One that failed has an error, which
 * the owner may have to fix. */
export const cutOff = (run?: WorkstreamRun) => run?.status === 'interrupted' && !run.error
export const latestFirst = (runs: WorkstreamRun[]) =>
  [...runs].sort((a, b) => Number(b.sequence ?? 0) - Number(a.sequence ?? 0))
export const lastOwnerAction = (work: Workstream) => work.history.findLast((entry) => entry.actor === 'human')?.id

// Freeze the row-to-photo mapping once. Future Markdown changes cannot reorder saved decisions.
export function snapshotPreview(preview: AssignmentPreview) {
  return { preview, products: preview.report ? productReview(preview.report) : undefined }
}

// Bind feedback to the immutable sample, independent of subsequent checkpoints and the final draft.
export function openPreviews(work: Workstream, runs: WorkstreamRun[]) {
  const resolved = new Set(
    work.history
      .filter((h) => h.invitation && (!h.feedback || h.feedback.answered) && (!h.selection || h.resolved))
      .map((h) => h.invitation),
  )
  const unique = new Set<string>()
  const lastReset = work.history.findLast(
    (h) => h.actor === 'human' && !h.invitation && !h.feedback && ['revise', 'steer'].includes(h.kind),
  )
  const owners = new Set(work.history.slice(lastReset ? work.history.indexOf(lastReset) : 0).map((h) => h.id))
  // Classifying an existing sample must not change the revision the owner is answering.
  // A rewritten question does get a new revision, with the original report still attached.
  const changes = work.history.filter(
    (entry) => entry.actor === 'sky' && entry.kind === 'request' && entry.requestChange,
  )
  const sampleId = (
    { summary, question, report, view }: AssignmentPreview,
    products?: ReturnType<typeof productReview>,
  ) => hash(JSON.stringify([work.id, work.assignment?.requestHash, { summary, question, report, view }, products]))
  const invitation = (revision: string, original: AssignmentPreview, origin: string) => {
    let preview = original
    for (const entry of changes) {
      const change = entry.requestChange!
      if (change.id !== revision) continue
      if (change.action === 'classify') preview = { ...preview, category: change.category }
      if (!entry.invitation && (change.action === 'withdraw' || change.action === 'resolve'))
        preview = { ...preview, question: undefined, category: undefined }
      if (change.action === 'revise' && change.question) {
        preview = { ...preview, question: change.question, category: change.category }
        revision = hash(JSON.stringify([revision, entry.id]))
        origin = entry.id
      }
    }
    return { revision, preview, origin }
  }
  const held = work.history
    .flatMap((entry) => {
      if (!owners.has(entry.id) || entry.actor !== 'sky' || !entry.keepQuestion || !entry.inReplyTo) return []
      const preview = {
        summary: 'Question still open',
        question: entry.inReplyTo.slice(0, 1000),
        category: entry.heldCategory,
      }
      const revision = sampleId(preview)
      return [{ ...invitation(revision, preview, entry.id), products: undefined }]
    })
    .reverse()
  return latestFirst(runs)
    .flatMap((run) => {
      if (!run.samples && lastReset && !owners.has(String(run.ownerAction))) return []
      return (run.samples ?? (run.preview ? [snapshotPreview(run.preview)] : []))
        .map(({ preview, products }) => {
          // An identical update after a restart still owns the original decisions.
          const revision = sampleId(preview, products)
          return { ...invitation(revision, preview, run.id), products }
        })
        .reverse()
    })
    .concat(held)
    .filter(({ revision, preview }) => {
      const digest = hash(JSON.stringify([preview.summary, preview.question, preview.report, preview.view]))
      if (unique.has(digest)) return false
      unique.add(digest)
      return !resolved.has(revision)
    })
}

export function lastPreview(work: Workstream, runs: WorkstreamRun[]) {
  return openPreviews(work, runs)[0]?.preview
}

/** Sky continues an assignment by itself, but one that is always cut off would cost a full attempt every time.
 * Retry, an answer or new feedback starts a new count. */
const attempts = 4
export function continueLimit(work: Workstream, runs: WorkstreamRun[]) {
  // Ordinary assignments use the daily budget and the operational monitor. Keep repair attempts bounded.
  if (!isHealthInvestigation(work)) return
  const latest = latestFirst(runs).slice(0, attempts)
  const action = lastOwnerAction(work)
  // Permit one check of a tested repair. Another interruption has its own run ID
  // and is still subject to the original limit.
  if (
    latest.length &&
    work.history.some((h) => h.actor === 'sky' && h.kind === 'recheck' && h.recoveryKey && h.retryOf === latest[0].id)
  )
    return
  if (latest.length === attempts && latest.every((run) => cutOff(run) && run.ownerAction === action))
    return `${latest[0].summary} This assignment has now been cut off ${attempts} times in a row. Retry to continue where it left off, or cancel it and assign a smaller part.`
}

export function assignmentHold(work: Workstream, draft: Activity | undefined, grant: SkyGrant) {
  if (grant.mode === 'off' || work.state !== 'active') return 'Paused in Projects.'
  if (work.assignment?.awaitingGoAhead) return 'Waiting for permission to start.'
  if (draft?.executor !== 'sky') return 'Waiting for the owner.'
  if (draft.state === 'ready') return
  if (awaitingEvidence(draft) && grant.actionPolicies[draftActivity]?.activityTitle === draft.title) return
  if (draft.actionVerification?.outcome === 'accepted') return 'Ready for owner review.'
  return draft.waitingFor || 'No pending draft.'
}

export async function assignmentEvidence(store: WorkstreamStore, work: Workstream, draft: Activity) {
  if (isHealthInvestigation(work)) return { documents: [], versions: {}, changed: [] }
  const preferred = work.assignment?.initiativeSource
  const [shared, messages] = await Promise.all([
    store.sharedSources([work.title, work.intent, draft.notes].join(' '), preferred),
    recentMessages(
      store.notebookRoot,
      [work.title, work.intent, draft.notes, draft.waitingFor].filter(Boolean).join(' '),
      { preferred: preferred?.startsWith('msg-') ? preferred : undefined },
    ),
  ])
  const documents = [...shared, ...messages]
  const versions = Object.fromEntries(documents.map((s) => [s.id, s.version]))
  const changed = documents.filter((s) => work.assignment?.observedSources?.[s.id] !== s.version)
  return { documents, versions, changed }
}

/** Read owner preferences for assignment prompting. Never throws or grants authority. */
export async function assignmentLessons(store: WorkstreamStore): Promise<string> {
  const lessons = await readAgentLessons(store.notebookRoot).catch(() => [])
  return formatLessonsPrompt(lessons)
}

// A short answer needs the question it answered. Keep agent-authored questions out of the cited sources.
export function assignmentContext(work: Workstream, policy = defaultWorkPolicy) {
  return {
    profile: work.assignment?.profile,
    autoComplete: policy.autoComplete && (!isHealthInvestigation(work) || !!repairIncident(work)),
    workPolicy: policy,
    approachApproved: work.history.some((h) => h.kind === 'approveApproach' && h.actor === 'human'),
    initiativeSource: work.assignment?.initiativeSource,
    heartbeat: work.assignment?.heartbeat,
    initiativeNote: work.assignment?.initiativeNote,
    ownerDirection: work.history
      .filter((h) => h.actor === 'human' && (h.feedback || h.kind === 'steer'))
      .slice(-6)
      .map((h) => ({ ...(h.feedback ?? { scope: 'unclassified' }), feedback: h.summary, about: h.requestTitle })),
    productChoices: work.history.flatMap((h) =>
      h.selection
        ? [
            {
              batch: h.invitation?.slice(0, 12),
              row: h.selection.index + 1,
              item: h.inReplyTo,
              decision: h.selection.choice,
            },
          ]
        : [],
    ),
    clarifications: work.history
      .filter(
        (entry) =>
          (entry.kind === 'revise' || entry.kind === 'steer' || entry.kind === 'choose') &&
          entry.inReplyTo &&
          (entry.feedback ? entry.feedback.answered : entry.kind !== 'steer'),
      )
      .slice(-8)
      .map((entry) => ({ question: entry.inReplyTo?.slice(0, 3000), answer: entry.summary })),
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
        ...(assignment.initiativeNote ? [{ id: assignment.initiativeSource, content: assignment.initiativeNote }] : []),
        // The monitor observation precedes the instructions in the fixed investigation brief.
        ...(isHealthInvestigation(work) ? [{ id: 'health', content: work.intent.split('\n\n')[0] }] : []),
      ]
    : [{ id: 'brief', content: work.intent }]
  if (assignment?.document) primary.push({ id: 'attachment', content: assignment.document.text })
  return [...primary, ...(feedback ? [{ id: 'feedback', content: feedback }] : [])].map((source) => ({
    ...source,
    version: hash(source.content),
  }))
}

/** Progress stays in this project. Only a final deliverable goes to the independent checker. */
export async function assignmentReview(
  work: Workstream,
  previous: { id: string; content: string; error?: string; truncated: boolean } | undefined,
  generate: typeof draftAssignment,
  signal: AbortSignal,
  sharedDocuments: SharedSource[] = [],
  checks?: AssignmentChecks,
  lessons = '',
  newFeedback = false,
): Promise<
  WorkstreamReview &
    Pick<AssignmentAnswer, 'progress' | 'todos' | 'resource' | 'category' | 'view'> & { preview?: AssignmentPreview }
> {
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
          projectId: work.id,
          progress: work.assignment?.progress,
          projectTodos: plannedTodos(work),
          attachedDocument: work.assignment?.document,
          ...(collectionDocuments.length ? { sharedDocuments: collectionDocuments } : {}),
          ...(incomingMessages.length ? { incomingMessages } : {}),
          title: work.title,
          brief: work.intent,
          due: work.due,
          feedback: activity.notes,
          newFeedback,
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
      result.progress = { notes: 'Keep this question open. Continue the ready project to-dos.' }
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
    preview,
    view: preview ? undefined : result.view,
    progress: result.progress && progress.parse(result.progress),
    todos: result.todos,
    summary,
    understanding: summary,
    waitingFor: question,
    category: question ? result.category : undefined,
    resource: question ? result.resource : undefined,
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
