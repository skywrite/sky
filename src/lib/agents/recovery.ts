import { randomUUID } from 'node:crypto'
import {
  assignmentHold,
  awaitingEvidence,
  canCommissionMission,
  draftActivity,
  effortLimit,
  lastOwnerAction,
  isAssignment,
  isHealthInvestigation,
  prerequisitesMet,
  workRequest,
} from '#lib/agents/work/assignment.ts'
import { plannedTodos, readyTodos, resumeHold } from '#lib/agents/work/assignmentProgress.ts'
import type { AssignmentResource } from '#lib/agents/work/schema.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import type { AssignmentGrant } from '#lib/agents/work/types.ts'
import { hash } from '#lib/jobs/files.ts'
import { WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { requestBroker } from './broker/client.ts'
import { checkAssignments } from './maintenance/assignmentHealth.ts'
import type { OperationalMonitor } from './maintenance/health.ts'
import { revisitDiagnosis } from './maintenance/revisit.ts'
import { terminalGuest } from './terminal/mod.ts'

// A stable version is a reason to look again, never evidence or a grant. Null means
// positively absent. A failed probe must not rearm a previously tried resource.
export type ResourceProbe = (resource: AssignmentResource) => Promise<string | null | undefined>

export const probeGuestResource: ResourceProbe = async (resource) => {
  if (!terminalGuest()) return
  if (resource === 'publicPage') {
    const { browserBinary } = await import('#lib/browser/mcp/browserDriver.ts')
    return (await browserBinary()) ? 'read_public_page:1' : null
  }
  const result = await requestBroker({ op: 'folders' }, AbortSignal.timeout(5000))
  if (!result.ok || !result.folders) return
  const readable = result.folders
    .filter((item) => item.access.read)
    .map(({ id, access }) => [id, access.subfolders, access.future])
    .sort(([a], [b]) => String(a).localeCompare(String(b)))
  return readable.length ? hash(JSON.stringify(readable)) : null
}

export function recoverableQuestion(work: WorkstreamRecord) {
  const assignment = work.assignment
  if (!assignment || !isAssignment(work) || work.state !== 'active' || isHealthInvestigation(work)) return
  if (
    workRequest(work)?.withdrawal ||
    assignment.awaitingGoAhead ||
    assignment.approvedDigest ||
    assignment.completedDigest ||
    (assignment.progress?.waitForAction && !readyTodos(work, undefined, () => true).length)
  )
    return
  const task = work.activities.find((a) => a.id === draftActivity)
  if (task?.kind !== 'action' || task.subworkstreamId || task.executor !== 'sky' || !awaitingEvidence(task)) return
  if (!assignment.resourceWait && !work.activities.some((a) => a.assignmentTodo && a.state === 'ready')) return
  return task
}

/** Change only the scheduling state. The worker still checks the grant, effort limits and
 * prerequisites under its run lock. The original question is never recorded as answered. */
export async function reconsiderQuestion(
  work: WorkstreamRecord,
  grant: AssignmentGrant,
  now: string,
  probe: ResourceProbe,
): Promise<{ state: 'queued' | 'waiting' | 'reset'; message: string } | undefined> {
  const task = recoverableQuestion(work)
  if (!work.sky || !task || assignmentHold(work, task, grant) || resumeHold(work, now)) return
  const delegated = grant.mode === 'drive' && !!grant.actionPolicies[draftActivity]
  const wait = work.assignment!.resourceWait
  let reason: string
  // Without a broker receipt, every referenced action is still pending.
  if (readyTodos(work, undefined, () => true).length) {
    reason = 'Other to-dos are ready while the question stays open.'
  } else {
    if (!wait || !canCommissionMission(work)) return
    if (wait.kind === 'linkedFolder' && !delegated)
      return { state: 'waiting', message: 'This assignment cannot use linked folders. Review its settings in Work.' }
    const label = wait.kind === 'publicPage' ? 'the agent’s browser' : 'linked folder access'
    const version = await probe(wait.kind).catch(() => undefined)
    if (version === undefined)
      return { state: 'waiting', message: 'Could not check ' + label + '. Heartbeat will check again.' }
    if (version === null) {
      const reset = !!wait.checked
      delete wait.checked
      return {
        state: reset ? 'reset' : 'waiting',
        message:
          wait.kind === 'publicPage'
            ? 'The agent’s browser is missing. Check Software & Updates.'
            : 'No linked folder is readable. Check folder access in Resources.',
      }
    }
    if (version === wait.checked)
      return { state: 'waiting', message: 'The last attempt still needs input. Review the question in Work.' }
    wait.checked = version
    reason =
      wait.kind === 'publicPage'
        ? 'The agent’s browser is installed. Public research can be checked again.'
        : 'A linked folder is readable. The agent can check for the missing files again.'
  }
  work.history.push({
    id: randomUUID(),
    at: now,
    actor: 'sky',
    kind: 'recheck',
    activityId: task.id,
    summary: reason,
    inReplyTo: task.waitingFor,
    ...(!wait && {
      keepQuestion: true,
      heldCategory: work.assignment?.requestCategory,
      heldApp: work.assignment?.requestApp,
    }),
  })
  task.state = 'ready'
  task.waitingFor = ''
  delete work.sky.waitingFor
  work.sky.lastSummary = reason
  work.updated = now
  return { state: 'queued', message: reason }
}

// A plan may point out remaining work that wasn't in the to-do list. It cannot
// answer a question, reopen a completed assignment, or extend an assignment's scope.
export function canRevisit(work: WorkstreamRecord) {
  const assignment = work.assignment
  const task = work.activities.find((a) => a.id === draftActivity)
  return !!(
    assignment &&
    isAssignment(work) &&
    work.state === 'active' &&
    !isHealthInvestigation(work) &&
    !workRequest(work)?.withdrawal &&
    canCommissionMission(work) &&
    !work.sky.error &&
    !assignment.awaitingGoAhead &&
    !assignment.approvedDigest &&
    !assignment.completedDigest &&
    !assignment.resourceWait &&
    task?.kind === 'action' &&
    !task.subworkstreamId &&
    task.executor === 'sky' &&
    (awaitingEvidence(task) || (task.state === 'ready' && assignment.progress?.waitForAction))
  )
}

export async function revisitAssignment(
  store: AssignmentStore,
  records: WorkstreamRecord[],
  work: WorkstreamRecord,
  now: string,
  reason: string,
  folderVersion?: string,
) {
  if (!work.sky || !canRevisit(work) || resumeHold(work, now)) return false
  const task = work.activities.find((a) => a.id === draftActivity)!
  const grant = await store.getGrant(work.id)
  if (
    grant.mode !== 'drive' ||
    grant.actionPolicies[draftActivity]?.activityTitle !== task.title ||
    !prerequisitesMet(task, records) ||
    effortLimit(grant, await store.runs(work), store.today(), store)
  )
    return false
  const assignment = work.assignment!
  // A reworded question or another tick isn't progress. Permit one reconsideration
  // per input until an owner decision, a completed step, or a folder change.
  const key = hash(
    JSON.stringify([
      'follow-up',
      assignment.requestHash,
      lastOwnerAction(work),
      folderVersion,
      plannedTodos(work)
        .filter((t) => t.done)
        .map((t) => t.title)
        .sort(),
    ]),
  )
  if (work.history.some((entry) => entry.recoveryKey === key)) return false
  const waiting = task.waitingFor
  work.history.push({
    id: randomUUID(),
    at: now,
    actor: 'sky',
    kind: 'recheck',
    activityId: task.id,
    recoveryKey: key,
    summary: reason,
    ...(waiting && {
      inReplyTo: waiting,
      keepQuestion: true,
      heldCategory: work.assignment?.requestCategory,
      heldApp: work.assignment?.requestApp,
    }),
  })
  task.state = 'ready'
  task.waitingFor = ''
  if (assignment.progress) delete assignment.progress.waitForAction
  delete work.sky.waitingFor
  work.sky.lastSummary = reason
  work.updated = now
  await store.commitRunEffect(work, work.revision, grant.revision)
  return true
}

export async function recoverAssignments(
  store: AssignmentStore,
  now: string,
  active: () => Promise<boolean>,
  probe: ResourceProbe,
  monitor?: OperationalMonitor,
) {
  const records = await store.list()
  const waiting = records.filter(recoverableQuestion)
  const queued: string[] = []
  const blocked: string[] = []
  if ((!waiting.length && !monitor && !store.requestReviews && !store.operationStatus) || !(await active()))
    return { queued, blocked }
  if (monitor) {
    try {
      const results = await checkAssignments(store, records, monitor, now, active)
      queued.push(...results.queued)
      blocked.push(...results.blocked)
    } catch {
      blocked.push('Could not check failed assignments. Check guest health and storage.')
    }
  }
  for (const work of records.filter(isHealthInvestigation)) {
    try {
      const message = await revisitDiagnosis(store, work, now, active)
      if (message) queued.push('Queued “' + work.title + '”. ' + message)
    } catch (error) {
      if (error instanceof WorkstreamError && error.status === 409) continue
      blocked.push('Could not check the diagnosis for “' + work.title + '”. Heartbeat will retry.')
    }
  }
  const probes = new Map<AssignmentResource, ReturnType<ResourceProbe>>()
  const once: ResourceProbe = (kind) => {
    const result = probes.get(kind) ?? probe(kind)
    probes.set(kind, result)
    return result
  }
  for (const work of waiting) {
    const task = recoverableQuestion(work)!
    if (!prerequisitesMet(task, records)) continue
    const title = '“' + work.title.slice(0, 120) + '”'
    try {
      const grant = await store.getGrant(work.id)
      const change = await reconsiderQuestion(work, grant, now, once)
      if (!change) continue
      if (change.state !== 'waiting') {
        if (!(await active()) || (await store.getGrant(work.id)).revision !== grant.revision) continue
        await store.put(work, work.revision)
      }
      if (change.state === 'queued') queued.push('Queued ' + title + '. ' + change.message)
      else blocked.push(title + ' is waiting. ' + change.message)
    } catch (error) {
      // An owner decision or another run won. The next check reads the new question.
      if (error instanceof WorkstreamError && error.status === 409) continue
      blocked.push('Could not recheck ' + title + '. Review this assignment in Work.')
    }
  }
  if (store.requestReviews && (await active())) {
    // Record the previous outcome before the next attempt replaces it. Never wait for a model here.
    const warning = await store.requestReviews.warning().catch(() => 'Could not read the last question review.')
    if (warning) blocked.push(warning)
    try {
      await store.requestReviews.start(queued.length ? await store.list() : records)
    } catch {
      blocked.push('Could not start question review. Check guest health and storage. Outstanding questions stay open.')
    }
  }
  return { queued, blocked }
}
