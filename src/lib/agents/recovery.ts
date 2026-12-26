import { randomUUID } from 'node:crypto'
import { hash } from '#lib/outbox/files.ts'
import {
  assignmentHold,
  awaitingEvidence,
  canCommissionMission,
  draftActivity,
  isAssignment,
  isHealthInvestigation,
  prerequisitesMet,
} from '#lib/workstreams/assignment.ts'
import { readyTodos, resumeHold } from '#lib/workstreams/assignmentProgress.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import {
  WorkstreamError,
  type AssignmentResource,
  type SkyGrant,
  type WorkstreamRecord,
} from '#lib/workstreams/types.ts'
import { requestBroker } from './broker/client.ts'
import { checkAssignments } from './maintenance/assignmentHealth.ts'
import type { OperationalMonitor } from './maintenance/health.ts'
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
    assignment.awaitingGoAhead ||
    assignment.approvedDigest ||
    assignment.completedDigest ||
    assignment.progress?.waitForAction
  )
    return
  const task = work.activities.find((a) => a.id === draftActivity)
  if (task?.kind !== 'action' || task.subworkstreamId || task.executor !== 'sky' || !awaitingEvidence(task)) return
  if (
    !assignment.resourceWait &&
    !(assignment.autonomous && work.activities.some((a) => a.assignmentTodo && a.state === 'ready'))
  )
    return
  return task
}

/** Change only the scheduling state. Projects still checks the grant, effort limits and
 * prerequisites under its run lock. The original question is never recorded as answered. */
export async function reconsiderQuestion(
  work: WorkstreamRecord,
  grant: SkyGrant,
  now: string,
  probe: ResourceProbe,
): Promise<{ state: 'queued' | 'waiting' | 'reset'; message: string } | undefined> {
  const task = recoverableQuestion(work)
  if (!task || assignmentHold(work, task, grant) || resumeHold(work, now)) return
  const delegated = work.assignment!.autonomous && grant.mode === 'drive'
  const wait = work.assignment!.resourceWait
  let reason: string
  // Without a broker receipt, every referenced action is still pending.
  if (delegated && readyTodos(work, undefined, () => true).length) {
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
  })
  task.state = 'ready'
  task.waitingFor = ''
  delete work.sky.waitingFor
  work.sky.lastSummary = reason
  work.updated = now
  return { state: 'queued', message: reason }
}

export async function recoverAssignments(
  store: WorkstreamStore,
  now: string,
  active: () => Promise<boolean>,
  probe: ResourceProbe,
  monitor?: OperationalMonitor,
) {
  const records = await store.list()
  const waiting = records.filter(recoverableQuestion)
  const queued: string[] = []
  const blocked: string[] = []
  if ((!waiting.length && !monitor) || !(await active())) return { queued, blocked }
  if (monitor) {
    try {
      const results = await checkAssignments(store, records, monitor, now, active)
      queued.push(...results.queued)
      blocked.push(...results.blocked)
    } catch {
      blocked.push('Could not check failed assignments. Check guest health and storage.')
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
      blocked.push('Could not recheck ' + title + '. Review the project and its permissions in Projects.')
    }
  }
  return { queued, blocked }
}
