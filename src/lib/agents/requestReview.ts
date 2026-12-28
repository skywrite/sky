import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import {
  awaitingEvidence,
  dailyEffortLimit,
  draftActivity,
  isAssignment,
  isHealthInvestigation,
  openPreviews,
} from '#lib/workstreams/assignment.ts'
import { assignmentActions } from '#lib/workstreams/assignmentActions.ts'
import { plannedTodos } from '#lib/workstreams/assignmentProgress.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import {
  WorkstreamError,
  type AssignmentRecord,
  type WorkstreamRecord,
  type WorkstreamRun,
} from '#lib/workstreams/types.ts'
import type { QuestionCategory } from '#universal/agentRequests.ts'
import { workPolicy } from './managedGuest.ts'
import type { ResourceProbe } from './recovery.ts'
import { requestPlan, type RequestReview } from './requestPlan.ts'

export interface RequestReviewer {
  build: () => Promise<string>
  active: () => Promise<boolean>
  review: (context: Record<string, unknown>, signal: AbortSignal) => Promise<{ reviews: RequestReview[] }>
}

type Ask = {
  id: string
  question: string
  category?: QuestionCategory
  context: string
  index: number
  blocking: boolean
  products?: string[]
}

function questions(work: AssignmentRecord, runs: WorkstreamRun[]) {
  const asks: Ask[] = []
  const task = work.activities.find((a) => a.id === draftActivity)!
  if (awaitingEvidence(task) && !task.actionVerification && !work.assignment!.resourceWait) {
    asks.push({
      id: hash(JSON.stringify([work.id, 'waiting', task.waitingFor])),
      question: task.waitingFor,
      category: work.assignment!.requestCategory,
      blocking: true,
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
      context: preview.summary,
      index: work.history.findIndex((h) => h.operationId === origin || h.id === origin),
    })
  }
  return asks
}

function evidenceFor(work: WorkstreamRecord, runs: WorkstreamRun[]) {
  const progress = new Set(
    runs.filter((r) => r.status === 'completed' && (r.workProgress || r.terminalVerified)).map((r) => r.id),
  )
  return work.history
    .flatMap((h, index) => {
      const owner =
        h.actor === 'human' &&
        ['revise', 'steer', 'choose'].includes(h.kind) &&
        !h.proposalOnly &&
        (!h.feedback || h.feedback.answered)
      if (!owner && !(h.actor === 'sky' && h.operationId && progress.has(h.operationId))) return []
      return [
        {
          id: h.id,
          index,
          owner,
          selection: !!h.selection,
          text: h.summary.slice(0, 2000),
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
    throw new Error('The request review did not cover the outstanding questions.')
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
    if (ask.blocking) {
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

async function reviewOne(
  store: WorkstreamStore,
  work: WorkstreamRecord,
  reviewer: RequestReviewer,
  environment: () => Promise<Record<string, unknown>>,
  signal: AbortSignal,
  now: string,
  active: () => Promise<boolean>,
) {
  const assignment = work.assignment
  if (
    !isAssignment(work) ||
    !assignment ||
    !['active', 'completed'].includes(work.state) ||
    isHealthInvestigation(work) ||
    // A daily scheduling hold leaves existing questions reviewable. Never clear the hold or start another run.
    (work.sky.error && work.sky.error !== dailyEffortLimit) ||
    assignment.awaitingGoAhead ||
    assignment.approvedDigest ||
    assignment.progress?.waitForAction
  )
    return
  const task = work.activities.find((a) => a.id === draftActivity)
  if (
    !task ||
    task.executor !== 'sky' ||
    task.outboxId ||
    task.subworkstreamId ||
    task.actionVerification?.requiresExternalResult ||
    task.actionVerification?.requiresOwnerReview ||
    (work.state === 'active' && (task.actionVerification || assignment.completedDigest))
  )
    return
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
  const actions = assignmentActions(store, work)
  await actions.recover()
  if (actions.outstanding().length) return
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
  if (!asks.length || !(await active())) return
  const plan = requestPlan.parse(await reviewer.review({ ...context, requests: asks }, signal))
  signal.throwIfAborted()
  const next = structuredClone(work)
  const queued = applyPlan(next, asks, evidence, plan.reviews, now)
  return withLock(
    join(store.stateDir, work.id + '.run.lock'),
    async () => {
      if (
        !(await active()) ||
        (await store.get(work.id))?.revision !== work.revision ||
        (await store.getGrant(work.id)).revision !== grant.revision ||
        !(await intact())
      )
        return
      const latest = await store.runs(work)
      if (latest.some((r) => r.status === 'running') || hash(JSON.stringify(latest)) !== hash(JSON.stringify(runs)))
        return
      if (next.history.length !== work.history.length) {
        next.updated = now
        if (work.state === 'active') await store.commitRunEffect(next, work.revision, grant.revision)
        else await store.put(next, work.revision)
      }
      const remaining = new Set(all.filter((a) => !seen.has(a.id) && !asks.includes(a)).map((a) => a.id))
      const ids = questions(next, runs)
        .map((a) => a.id)
        .filter((id) => !remaining.has(id))
      await atomicWrite(file, JSON.stringify({ digest, ids }))
      return queued
    },
    false,
  )
}

export async function reviewAgentRequests(
  store: WorkstreamStore,
  records: WorkstreamRecord[],
  now: string,
  active: () => Promise<boolean>,
  probe: ResourceProbe,
) {
  const queued: string[] = []
  const blocked: string[] = []
  const reviewer = store.requestReviewer
  if (!reviewer) return { queued, blocked }
  const read = async () => {
    const [build, browser, folders] = await Promise.all([
      reviewer.build(),
      probe('publicPage').catch(() => undefined),
      probe('linkedFolder').catch(() => undefined),
    ])
    return { build, publicBrowser: browser, readableFolders: folders }
  }
  let current: ReturnType<typeof read> | undefined
  const environment = () => (current ??= read())
  // Bound the whole pass so a large backlog cannot monopolize Heartbeat.
  const signal = AbortSignal.timeout(30_000)
  for (const work of records) {
    if (signal.aborted) break
    try {
      if (await reviewOne(store, work, reviewer, environment, signal, now, active))
        queued.push('Rechecking “' + work.title + '” after reviewing the outstanding question.')
    } catch (error) {
      if (error instanceof WorkstreamError && error.status === 409) continue
      blocked.push('Could not review questions for “' + work.title + '”. Heartbeat will retry.')
    }
  }
  return { queued, blocked }
}
