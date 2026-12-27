import { randomUUID } from 'node:crypto'
import { hash } from '#lib/outbox/files.ts'
import {
  assignmentHold,
  canCommissionMission,
  cutOff,
  draftActivity,
  effortLimit,
  isAssignment,
  isHealthInvestigation,
  lastOwnerAction,
  latestFirst,
  prerequisitesMet,
  repairBaseline,
  repairIncident,
} from '#lib/workstreams/assignment.ts'
import { assignmentActions } from '#lib/workstreams/assignmentActions.ts'
import { readyTodos, resumeHold } from '#lib/workstreams/assignmentProgress.ts'
import { strandedByRestart } from '#lib/workstreams/modelCheck.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { assignmentTerminal } from '#lib/workstreams/terminalAssignment.ts'
import type { SkyGrant, WorkstreamRecord, WorkstreamRun } from '#lib/workstreams/types.ts'
import { sharedModelReady } from '#shared/ai/sharedInference.ts'
import { legacyPublicRead } from '../terminal/jobs.ts'
import {
  failureThreshold,
  type AssignmentObservation,
  type AssignmentProblem,
  type OperationalMonitor,
} from './health.ts'

type Candidate = {
  work: WorkstreamRecord
  grant: SkyGrant
  runs: WorkstreamRun[]
  sample: AssignmentObservation
}

async function blockedInlineRead(store: WorkstreamStore, item: Candidate) {
  const {
    work,
    grant,
    runs: [last],
  } = item
  // A current, structured refusal is an actual policy decision. A path ending in
  // input.url alone does not identify a valid local tool call.
  if (last.modelFailure) return false
  if (!last.sharedModels || !last.error?.includes('Pi could not finish. Check the agent’s coding model')) return false
  const journal = assignmentTerminal(store, work, grant.revision, undefined, true)
  const { key, missions } = await journal.recover()
  const mission = missions.at(-1)
  if (!mission || mission.result || mission.attempt !== work.assignment!.retries) return false
  return legacyPublicRead(key + '-' + (missions.length - 1))
}

// One report per symptom, including across assignments. Only finite labels and digests
// enter health state. Neither messages nor guest-selected tools become repair instructions.
function diagnose(item: Candidate, inline: boolean) {
  const { runs, sample } = item
  const last = runs[0]
  const model = last.modelFailure
  const record = (kind: AssignmentProblem['kind'], evidence: unknown, attempts = 1) => {
    sample.issue = { kind, model, attempts, signature: hash(JSON.stringify([kind, evidence])) }
  }
  if (inline) return record('inline', 'public-page')
  if (model) {
    // A credential, price, account, resource or service denial cannot authorize a repair.
    if (['options', 'payload', 'depth'].includes(model.rule))
      record('request', [model.rule, model.field.replace(/\[\d+\]/g, '[]')])
    return
  }
  const tool = Object.entries(last.toolFailures ?? {}).find(([, n]) => n >= failureThreshold)
  if (tool) return record('terminal', tool[0], tool[1])
  if (last.status === 'failed' && last.error) {
    // Older versions lost the actual model refusal. Never infer its cause from the generic message.
    if (last.error.includes('Pi could not finish. Check the agent’s coding model')) return
    return record(last.terminalFailed ? 'terminal' : 'failed', hash(last.error))
  }
  const recent = runs.slice(0, failureThreshold)
  if (
    recent.length < failureThreshold ||
    recent.some((r) => r.ownerAction !== last.ownerAction || r.grantRevision !== last.grantRevision)
  )
    return
  if (recent.every((r) => r.terminalFailed)) record('terminal', 'mission', recent.length)
  else if (
    recent.every((r) => cutOff(r) && !r.modelAway) ||
    (last.progressDigest && recent.every((r) => r.status === 'completed' && r.progressDigest === last.progressDigest))
  )
    record('stalled', sample.subject, recent.length)
}

async function afterRepair(store: WorkstreamStore, repair: WorkstreamRecord) {
  if (repair.state !== 'active' || repair.assignment?.awaitingGoAhead) return false
  const last = latestFirst(await store.runs(repair))[0]
  const grant = await store.getGrant(repair.id)
  return (
    grant.mode !== 'off' &&
    last?.status === 'completed' &&
    last.grantRevision === grant.revision &&
    repairBaseline(repair, last) !== undefined
  )
}

/** A scheduled retry changes the input fingerprint and renews the unfinished mission once.
 * It grants no new authority. The normal Projects worker checks current evidence and budgets again. */
async function queue(
  store: WorkstreamStore,
  item: Candidate,
  active: () => Promise<boolean>,
  now: string,
  key: string,
  reason: string,
) {
  const { work, grant, runs } = item
  if (
    !work.sky.error ||
    work.history.some((entry) => entry.recoveryKey === key) ||
    effortLimit(grant, runs, store.today()) ||
    resumeHold(work, now)
  )
    return
  const actions = assignmentActions(store, work)
  const receipts = await actions.recover()
  // A recorded proposal can wait while a separate to-do proceeds. An uncertain
  // delivery still needs reconciliation and must never trigger an automatic retry.
  const pending = [...actions.outstanding(), ...receipts.filter((entry) => entry.state === 'pending')]
  if (pending.some(({ reference }) => !reference || !actions.pending(reference))) return
  if (pending.length && !readyTodos(work, undefined, () => true).length) return
  if (
    !(await active()) ||
    (await store.getGrant(work.id)).revision !== grant.revision ||
    latestFirst(await store.runs(work))[0]?.id !== runs[0].id
  )
    return
  work.assignment!.retries++
  delete work.sky.error
  work.sky.lastSummary = reason
  work.updated = now
  work.history.push({
    id: randomUUID(),
    actor: 'sky',
    kind: 'recheck',
    activityId: draftActivity,
    at: now,
    summary: reason,
    recoveryKey: key,
    retryOf: runs[0].id,
  })
  await store.commitRunEffect(work, work.revision, grant.revision)
  return 'Queued “' + work.title.slice(0, 120) + '”. ' + reason
}

export async function checkAssignments(
  store: WorkstreamStore,
  records: WorkstreamRecord[],
  monitor: OperationalMonitor,
  now: string,
  active: () => Promise<boolean>,
) {
  const queued: string[] = []
  const blocked: string[] = []
  const observations: AssignmentObservation[] = []
  const candidates: Candidate[] = []
  const watched = await monitor.watching()
  const checks = new Map<boolean, Promise<boolean>>()
  const ready = (image: boolean) => {
    const probe = checks.get(image) ?? sharedModelReady(image)
    checks.set(image, probe)
    return probe
  }
  for (const work of records) {
    if (!isAssignment(work) || isHealthInvestigation(work)) continue
    const subject = hash(work.id)
    if (work.state !== 'active' && !watched.has(subject)) continue
    const sample: AssignmentObservation = { subject, run: '' }
    observations.push(sample)
    try {
      const runs = latestFirst(await store.runs(work))
      const last = runs[0]
      if (!last) continue
      sample.run = hash(last.id)
      if (
        last.status === 'running' ||
        (last.modelAway && cutOff(last)) ||
        work.history.some((entry) => entry.actor === 'sky' && entry.retryOf === last.id)
      ) {
        sample.pending = true
        continue
      }
      const task = work.activities.find((a) => a.id === draftActivity)
      // Projects may finish several batches before Heartbeat polls again. A later
      // checkpoint can reuse the repaired mission's evidence without invoking it again.
      const retryOf = work.history.findLast((h) => h.actor === 'sky' && h.retryOf)?.retryOf
      const failed = retryOf ? runs.findIndex((r) => r.id === retryOf) : -1
      const since = failed > 0 ? runs.slice(0, failed) : []
      sample.terminalVerified =
        last.terminalVerified ||
        (since.some((r) => r.terminalVerified) &&
          since.every(
            (r) =>
              r.grantRevision === last.grantRevision &&
              r.ownerAction === last.ownerAction &&
              r.status === 'completed' &&
              !r.terminalFailed &&
              !r.error &&
              !r.modelFailure &&
              !Object.keys(r.toolFailures ?? {}).length,
          ))
      sample.verified =
        last.status === 'completed' &&
        !last.error &&
        !last.terminalFailed &&
        !last.modelFailure &&
        !Object.keys(last.toolFailures ?? {}).length &&
        (last.terminalVerified || !!last.progressDigest || !!last.artifactIds.length)
      if (
        !task ||
        task.state !== 'ready' ||
        task.kind !== 'action' ||
        task.subworkstreamId ||
        task.outboxId ||
        task.actionVerification?.requiresExternalResult ||
        task.actionVerification?.outcome === 'accepted' ||
        (work.assignment!.progress?.waitForAction && !readyTodos(work, undefined, () => true).length) ||
        work.assignment!.completedDigest ||
        work.assignment!.approvedDigest ||
        !canCommissionMission(work) ||
        !prerequisitesMet(task, records) ||
        last.ownerAction !== lastOwnerAction(work)
      )
        continue
      const grant = await store.getGrant(work.id)
      if (
        (grant.revision !== last.grantRevision && (!grant.migratedFrom || grant.migratedFrom !== last.grantRevision)) ||
        assignmentHold(work, task, grant) ||
        !grant.actionPolicies[draftActivity]
      )
        continue
      const item = { work, grant, runs, sample }
      const issue = last.modelFailure?.rule
      const quota = issue === 'daily_requests' || issue === 'daily_images'
      const inline = last.status === 'failed' && (await blockedInlineRead(store, item))
      const restart = strandedByRestart(last, runs[1])
      if (last.status === 'failed' && (quota || inline || restart)) {
        const reason = restart
          ? 'The shared model connection is back. Continuing from the saved work.'
          : quota
            ? 'The shared model budget is available again.'
            : 'The shared model now accepts local browser history.'
        if (await ready(issue === 'daily_images')) {
          const key = hash(
            JSON.stringify(
              inline ? ['inline', last.ownerAction, grant.revision] : [restart ? 'relay' : issue, last.id],
            ),
          )
          const result = await queue(store, item, active, now, key, reason)
          if (result) queued.push(result)
          sample.pending = true
          continue
        }
        if (quota || restart) {
          sample.pending = true
          continue
        }
      }
      diagnose(item, inline)
      if (sample.issue && (last.status === 'failed' || (sample.issue.kind === 'stalled' && cutOff(last))))
        candidates.push(item)
    } catch {
      sample.pending = true
      blocked.push('Could not check the latest run of “' + work.title.slice(0, 120) + '”. Heartbeat will check again.')
    }
  }
  if ((!watched.size && !observations.some((o) => o.issue)) || !(await active())) return { queued, blocked }
  const incidents = await monitor.assignments(observations)
  for (const item of candidates) {
    const incident = incidents.get(item.sample.subject)
    const repair = incident && records.find((record) => repairIncident(record) === incident)
    if (!repair || item.sample.issue?.kind === 'inline') continue
    try {
      if (!(await afterRepair(store, repair))) continue
      const result = await queue(
        store,
        item,
        active,
        now,
        incident,
        'A repair was tested. Retrying the affected assignment to verify it.',
      )
      if (result) queued.push(result)
    } catch {
      blocked.push('Could not confirm the repair. Heartbeat will check again.')
    }
  }
  return { queued, blocked }
}
