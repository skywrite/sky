import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { APICallError, RetryError } from 'ai'
import { ZodError } from 'zod'
import {
  answersRequest,
  awaitingEvidence,
  dailyEffortLimit,
  draftActivity,
  isAssignment,
  isHealthInvestigation,
  openPreviews,
  workRequest,
} from '#lib/agents/work/assignment.ts'
import { assignmentActions } from '#lib/agents/work/assignmentActions.ts'
import { plannedTodos } from '#lib/agents/work/assignmentProgress.ts'
import { missingModelKey } from '#lib/agents/work/modelCheck.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import type { AssignmentRecord, AssignmentRun } from '#lib/agents/work/types.ts'
import { atomicWrite, FileError, hash, readOptional, withLock } from '#lib/jobs/files.ts'
import { ItemDecision } from '#lib/views/decisions.ts'
import { AppSlug, type RequestApp } from '#lib/views/schema.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { temporary } from '#shared/models/Chat/ChatEngine/streamRetry.ts'
import type { QuestionCategory } from '#universal/agentRequests.ts'
import { describeFailure, rejectionFrom } from './inference/rejection.ts'
import { workPolicy } from './managedGuest.ts'
import type { ResourceProbe } from './recovery.ts'
import { requestPlan, type RequestReview } from './requestPlan.ts'

export interface RequestReviewer {
  build: () => Promise<string>
  active: () => Promise<boolean>
  review: (context: Record<string, unknown>, signal: AbortSignal) => Promise<{ reviews: RequestReview[] }>
  probe: ResourceProbe
  wakeAgent: () => Promise<void>
  now?: () => string
}

export interface ReviewResult {
  queued: number
  failures: { revision: string; reason: string }[]
}

// Only fixed explanations and the host's validated refusal fields can reach the job record.
// An SDK error may contain the entire request, response, or a private file path.
class ReviewError extends Error {}

function modelProblem(error: unknown) {
  const refused = rejectionFrom(error)
  if (refused) return describeFailure(refused)
  const cause = RetryError.isInstance(error) ? error.lastError : error
  if (cause instanceof Error && missingModelKey(cause.message))
    return 'The review model has no connection. Check AI & Shared Models.'
  if (APICallError.isInstance(cause) && cause.statusCode)
    return 'The review model returned HTTP ' + cause.statusCode + '. Check its connection and usage limits.'
  if (cause instanceof Error && ['AbortError', 'TimeoutError'].includes(cause.name))
    return 'The review model was interrupted before it finished.'
  if (temporary(error)) return 'The review model is temporarily unavailable.'
  if (cause instanceof ZodError) return 'The model returned an invalid question review.'
  if (cause instanceof WorkstreamError && cause.status === 503 && cause.message.includes('cut off'))
    return 'The review model reached its output limit.'
  return 'The model did not return a usable review. Check Agent request review in Settings → AI → Models.'
}

type Ask = {
  id: string
  question: string
  category?: QuestionCategory
  context: string
  index: number
  blocking: boolean
  app?: RequestApp
  products?: string[]
}

function questions(work: AssignmentRecord, runs: AssignmentRun[]) {
  const asks: Ask[] = []
  const task = work.activities.find((a) => a.id === draftActivity)!
  const request = workRequest(work)
  if (
    request &&
    !request.withdrawal &&
    awaitingEvidence(task) &&
    !task.actionVerification &&
    !work.assignment!.resourceWait
  ) {
    asks.push({
      id: request.id,
      question: task.waitingFor,
      category: work.assignment!.requestCategory,
      blocking: true,
      app: work.assignment!.requestApp,
      context: work.sky.lastSummary ?? '',
      index: work.history.findLastIndex((h) => h.operationId || h.requestChange?.action === 'revise'),
    })
  }
  for (const { preview, revision, products, origin } of openPreviews(work, runs)) {
    if (!preview.question) continue
    asks.push({
      id: revision,
      question: preview.question,
      category: preview.category ?? (products ? 'decision' : undefined),
      products: products?.slice(0, 12).map((p) => p.name),
      blocking: false,
      app: preview.app,
      context: preview.summary,
      index: work.history.findIndex((h) => h.operationId === origin || h.id === origin),
    })
  }
  return asks
}

function evidenceFor(work: WorkstreamRecord, runs: AssignmentRun[]) {
  const progress = new Set(
    runs.filter((r) => r.status === 'completed' && (r.workProgress || r.terminalVerified)).map((r) => r.id),
  )
  // Only the latest recorded choice per item is useful, including an undo. Live app state stays in the VM.
  const receipts = new Map<string, { index: number; text: string }>()
  const item = ItemDecision.extend({ slug: AppSlug })
  for (const [index, h] of work.history.entries()) {
    if (!h.appDecision || h.actor !== 'human' || h.kind !== 'steer' || h.proposalOnly) continue
    const result = item.safeParse(h.appDecision)
    if (result.success)
      receipts.set(JSON.stringify([result.data.slug, result.data.id]), { index, text: JSON.stringify(result.data) })
  }
  const selections = new Map([...receipts.values()].map(({ index, text }) => [index, text]))
  return work.history
    .flatMap((h, index) => {
      const choice = selections.get(index)
      if (h.appDecision && !choice) return []
      const owner =
        h.actor === 'human' && ['revise', 'steer', 'choose'].includes(h.kind) && !h.proposalOnly && answersRequest(h)
      if (!owner && !choice && !(h.actor === 'sky' && h.operationId && progress.has(h.operationId))) return []
      return [
        {
          id: h.id,
          index,
          owner,
          selection: !!h.selection || !!choice,
          text: choice ?? h.summary.slice(0, 2000),
          about: h.inReplyTo?.slice(0, 1000),
        },
      ]
    })
    .slice(-20)
}

// The model has no tools and never supplies answers. A quote from later work can make
// a question obsolete. It cannot supply an owner's choice or authorize an action.
function applyPlan(
  work: AssignmentRecord,
  asks: Ask[],
  evidence: ReturnType<typeof evidenceFor>,
  reviews: RequestReview[],
  now: string,
) {
  const task = work.activities.find((a) => a.id === draftActivity)!
  const byId = new Map(reviews.map((r) => [r.id, r]))
  if (byId.size !== asks.length || reviews.length !== asks.length || asks.some((a) => !byId.has(a.id)))
    throw new ReviewError('The model did not review each question exactly once.')
  let queued = false
  for (const ask of asks) {
    const review = byId.get(ask.id)!
    const category = ask.category ?? review.category
    const source = evidence.find((e) => e.id === review.source)
    let action = review.action
    if (action === 'consolidate') {
      const survivor = asks.find((a) => a.id === review.into)
      if (
        ask.blocking ||
        ask.products ||
        !survivor ||
        survivor.products ||
        ask.app?.slug !== survivor.app?.slug ||
        ask.app?.focus !== survivor.app?.focus ||
        ask.index < 0 ||
        survivor.index <= ask.index ||
        byId.get(survivor.id)?.action !== 'keep' ||
        (survivor.category ?? byId.get(survivor.id)?.category) !== category
      )
        action = 'keep'
    } else if (action !== 'keep') {
      if (
        ask.index < 0 ||
        !source ||
        source.index <= ask.index ||
        source.selection ||
        (ask.products && action === 'revise') ||
        !review.quote ||
        !source.text.includes(review.quote) ||
        (!source.owner && category === 'decision' && action !== 'withdraw') ||
        (action === 'revise' && (!review.question || review.question === ask.question))
      )
        action = 'keep'
    }
    if (action === 'keep' && ask.category) continue
    const change = action === 'keep' ? 'classify' : action
    const closed = change === 'withdraw' || change === 'resolve' || change === 'consolidate'
    if (ask.blocking && change !== 'withdraw') {
      work.assignment!.requestCategory = category
      if (change === 'revise') {
        task.waitingFor = review.question!
        work.sky.waitingFor = review.question!
      } else if (closed) {
        // Only release the question. The normal worker still has to verify the work.
        task.state = 'ready'
        task.waitingFor = ''
        delete work.sky.waitingFor
        delete work.assignment!.requestCategory
        delete work.assignment!.requestApp
        queued = true
      }
    }
    work.history.push({
      id: randomUUID(),
      actor: 'sky',
      at: now,
      kind: 'request',
      activityId: draftActivity,
      summary: change === 'classify' ? 'Classified the outstanding request as a ' + category + '.' : review.reason,
      inReplyTo: ask.question,
      // Removing a question must never consume a set of product choices.
      ...(!ask.blocking && !ask.products && closed && { invitation: ask.id, resolved: true }),
      requestChange: {
        id: ask.id,
        category,
        action: change,
        ...(change === 'revise' && { question: review.question }),
        ...(change === 'consolidate' && { into: review.into }),
        ...(change !== 'classify' && change !== 'consolidate' && { source: source!.id, quote: review.quote }),
      },
    })
  }
  return queued
}

// A lost or malformed cache costs a fresh review. It can never retire a request.
async function reviewedIds(file: string, digest: string) {
  const seen = new Set<string>()
  const saved = await readOptional(file)
  if (!saved) return seen
  try {
    const previous = JSON.parse(saved)
    if (previous?.digest === digest && Array.isArray(previous.ids))
      for (const id of previous.ids) if (typeof id === 'string') seen.add(id)
  } catch {
    // The next successful review replaces the cache.
  }
  return seen
}

function eligible(work: WorkstreamRecord): work is AssignmentRecord {
  const assignment = work.assignment
  if (
    !isAssignment(work) ||
    !assignment ||
    !['active', 'completed'].includes(work.state) ||
    // Only the agent itself may withdraw a repair request. Inferring an answer could release the work.
    isHealthInvestigation(work) ||
    // A daily scheduling hold leaves existing questions reviewable. Never clear the hold or start another run.
    (work.sky.error && work.sky.error !== dailyEffortLimit) ||
    assignment.awaitingGoAhead ||
    assignment.approvedDigest ||
    assignment.progress?.waitForAction
  )
    return false
  const task = work.activities.find((a) => a.id === draftActivity)
  if (
    !task ||
    task.executor !== 'sky' ||
    task.subworkstreamId ||
    task.actionVerification?.requiresExternalResult ||
    task.actionVerification?.requiresOwnerReview ||
    (work.state === 'active' && (task.actionVerification || assignment.completedDigest))
  )
    return false
  return true
}

export async function hasReviewQuestions(store: AssignmentStore, records: WorkstreamRecord[]) {
  for (const work of records) {
    if (!eligible(work)) continue
    // Leave unreadable records to the worker. It can report them and continue with the others.
    const runs = await store.runs(work).catch(() => undefined)
    if (!runs || questions(work, runs).length) return true
  }
  return false
}

async function reviewOne(
  store: AssignmentStore,
  work: AssignmentRecord,
  reviewer: RequestReviewer,
  environment: () => Promise<Record<string, unknown>>,
  signal: AbortSignal,
) {
  const assignment = work.assignment
  const task = work.activities.find((a) => a.id === draftActivity)!
  const grant = await store.getGrant(work.id)
  if (grant.mode !== 'drive' || grant.actionPolicies[draftActivity]?.activityTitle !== task.title) return
  const runs = await store.runs(work)
  if (runs.some((r) => r.status === 'running')) return
  const all = questions(work, runs)
  if (!all.length) return
  // A changed final deliverable belongs back in the owner's review queue.
  const intact = async () => {
    if (work.state !== 'completed') return true
    const artifact = task.artifactIds.at(-1)
    return (
      !!artifact &&
      !!assignment.completedDigest &&
      hash((await store.readArtifact(work, artifact)).content) === assignment.completedDigest
    )
  }
  if (!(await intact())) return
  const pendingAction = async () => {
    const actions = assignmentActions(store, work)
    await actions.recover()
    return actions.outstanding().length > 0
  }
  if (await pendingAction()) return
  const evidence = evidenceFor(work, runs)
  const context = {
    ...(await environment()),
    title: work.title,
    brief: work.intent,
    state: work.state,
    progress: assignment.progress?.summary,
    todos: plannedTodos(work).slice(-60),
    policy: workPolicy(store.agentConfigFile),
    evidence,
  }
  // Keep only digests locally. New feedback, a verified step, a grant or a build
  // change invalidates a previous pass. An unchanged Heartbeat spends no model call.
  const file = join(store.stateDir, work.id + '.request-review.json')
  const digest = hash(JSON.stringify([assignment.requestHash, grant.revision, context]))
  const seen = await reviewedIds(file, digest)
  const asks = all.filter((a) => !seen.has(a.id)).slice(0, 16)
  if (!asks.length || !(await reviewer.active())) return
  // Other reviews can take long enough for an owner to pause or change this assignment
  // while it waits in the queue. Check before sending any of its context to the model.
  if (
    (await store.get(work.id))?.revision !== work.revision ||
    (await store.getGrant(work.id)).revision !== grant.revision
  )
    return
  signal.throwIfAborted()
  let plan
  try {
    plan = requestPlan.parse(await reviewer.review({ ...context, requests: asks }, signal))
  } catch (error) {
    throw new ReviewError(modelProblem(error))
  }
  signal.throwIfAborted()
  const now = (reviewer.now ?? workstreamNow)()
  const next = structuredClone(work)
  const queued = applyPlan(next, asks, evidence, plan.reviews, now)
  return withLock(
    join(store.stateDir, work.id + '.run.lock'),
    async () => {
      if (
        !(await reviewer.active()) ||
        (await store.get(work.id))?.revision !== work.revision ||
        (await store.getGrant(work.id)).revision !== grant.revision ||
        !(await intact()) ||
        (await pendingAction())
      )
        return
      const latest = await store.runs(work)
      if (latest.some((r) => r.status === 'running') || hash(JSON.stringify(latest)) !== hash(JSON.stringify(runs)))
        return
      signal.throwIfAborted()
      let saved: WorkstreamRecord = work
      if (next.history.length !== work.history.length) {
        next.updated = now
        saved =
          work.state === 'active'
            ? await store.commitRunEffect(next, work.revision, grant.revision)
            : await store.put(next, work.revision)
      }
      const remaining = new Set(all.filter((a) => !seen.has(a.id) && !asks.includes(a)).map((a) => a.id))
      const ids = questions(next, runs)
        .map((a) => a.id)
        .filter((id) => !remaining.has(id))
      await atomicWrite(file, JSON.stringify({ digest, ids }), { sync: true })
      return { queued, saved, more: remaining.size > 0 }
    },
    false,
  )
}

// Only the detached worker waits for the model. Rebuild its queue from current assignments after
// a restart. Each committed batch advances the fingerprint before another batch starts.
export async function reviewAgentRequests(
  store: AssignmentStore,
  reviewer: RequestReviewer,
  signal = new AbortController().signal,
): Promise<ReviewResult> {
  const result: ReviewResult = { queued: 0, failures: [] }
  const read = async () => {
    const [build, browser, folders] = await Promise.all([
      reviewer.build(),
      reviewer.probe('publicPage').catch(() => undefined),
      reviewer.probe('linkedFolder').catch(() => undefined),
    ])
    return { build, publicBrowser: browser, readableFolders: folders }
  }
  let current: ReturnType<typeof read> | undefined
  const environment = () => (current ??= read())
  const records = await store.list()
  for (const work of records) {
    if (!eligible(work)) continue
    signal.throwIfAborted()
    if (!(await reviewer.active())) break
    try {
      const batch = await reviewOne(store, work, reviewer, environment, signal)
      // Give other assignments a turn before working through a large backlog.
      if (batch?.more) records.push(batch.saved)
      if (!batch?.queued) continue
      result.queued++
      if (!(await reviewer.active())) break
      try {
        await reviewer.wakeAgent()
      } catch {
        result.failures.push({
          revision: batch.saved.revision,
          reason: 'The question was resolved. Work could not restart. The next active Heartbeat will pick it up.',
        })
      }
    } catch (error) {
      signal.throwIfAborted()
      if ((error instanceof WorkstreamError || error instanceof FileError) && error.status === 409) continue
      result.failures.push({
        revision: work.revision,
        reason:
          error instanceof ReviewError
            ? error.message
            : 'Sky could not read or save the review. Check the assignment in Work.',
      })
    }
  }
  return result
}
