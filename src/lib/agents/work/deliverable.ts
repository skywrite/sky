import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { hash } from '#lib/jobs/files.ts'
import { collidingWorkstreamId, readableWorkstreamId, workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { Id, type Artifact } from '#lib/workstreams/types.ts'
import { workPolicy } from '../managedGuest.ts'
import { assessAssignment } from './ai.ts'
import { assignmentEvidence, draftActivity, prerequisitesMet } from './assignment.ts'
import { assignmentChecks } from './assignmentChecks.ts'
import { updateAssignmentTodos, verificationCandidate } from './assignmentProgress.ts'
import type { AssignmentStore } from './store.ts'
import type { AssignmentRecord } from './types.ts'

export const deliverable = verificationCandidate.extend({ id: Id })

// A private deliverable can be reviewed from the agent turn. The verifier checks the exact
// artifact and original grant. No scheduling, new execution or external publication happens here.
export async function submitDeliverable(
  store: AssignmentStore,
  work: AssignmentRecord,
  revision: string,
  { draft, summary, todos }: z.infer<typeof deliverable>,
  options: Pick<Parameters<typeof assignmentChecks>[0], 'terminal' | 'actions' | 'signal' | 'checkCurrent' | 'now'>,
) {
  const { now } = options
  const policy = workPolicy(store.agentConfigFile)
  const grant = await store.getGrant(work.id)
  const activity = work.activities.find((a) => a.id === draftActivity)
  if (
    !activity ||
    activity.state !== 'ready' ||
    activity.executor !== 'sky' ||
    work.state !== 'active' ||
    work.assignment.awaitingGoAhead ||
    grant.mode !== 'drive' ||
    grant.revision !== revision ||
    !grant.actionPolicies[activity.id] ||
    !prerequisitesMet(activity, await store.list())
  )
    return { error: 'Check the current owner instructions and review status. The result was not submitted.' }
  const base = readableWorkstreamId(work, workstreamIdentityTime())
  let id = base
  for (let i = 2; work.artifacts.some((item) => item.id.toLowerCase() === id.toLowerCase()); i++)
    id = collidingWorkstreamId(base, i)
  const shared = async () => (await assignmentEvidence(store, work, activity)).documents
  const documents = await shared()
  const checks = assignmentChecks({
    ...options,
    work,
    activity,
    grant,
    runId: id,
    workPolicy: policy,
    assess: assessAssignment,
    shared: documents,
    search: store.sharedSources,
    artifacts: [],
  })
  const verification = await checks.verify(draft, todos, summary)
  if (verification.outcome !== 'accepted')
    return { error: 'Check the result against the original instructions.', reasons: verification.reasons }
  await options.checkCurrent?.()
  if (JSON.stringify(await shared()) !== JSON.stringify(documents) || !prerequisitesMet(activity, await store.list()))
    return { error: 'The supporting evidence changed during review. Check it again.' }
  const complete =
    policy.autoComplete && workPolicy(store.agentConfigFile).autoComplete && verification.requiresOwnerReview === false
  const artifact: Artifact = {
    id,
    title: work.title,
    path: join(dirname(work.path), 'artifacts', id + '.md'),
    created: now,
    activityId: activity.id,
    kind: 'draft',
  }
  const next = structuredClone(work)
  if (todos) updateAssignmentTodos(next, todos)
  next.artifacts.push(artifact)
  const task = next.activities.find((a) => a.id === draftActivity)!
  task.artifactIds.push(id)
  task.actionVerification = verification
  task.state = complete ? 'done' : 'waiting'
  task.waitingFor = complete ? '' : 'Owner review of the prepared draft.'
  task.result = summary
  next.updated = now
  next.sky.lastSummary = summary
  delete next.sky.error
  delete next.assignment.progress
  if (complete) {
    next.state = 'completed'
    next.assignment.completedDigest = hash(draft)
  }
  next.history.push({
    id: randomUUID(),
    at: now,
    actor: 'sky',
    kind: 'prepared',
    activityId: activity.id,
    summary,
    operationId: id,
  })
  options.signal.throwIfAborted()
  const saved = await store.commitRunEffect(next, work.revision, revision, artifact, draft)
  Object.assign(work, saved)
  return { saved: true, status: complete ? 'completed' : 'review', published: false }
}
