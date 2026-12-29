import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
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
} from '#lib/agents/work/assignment.ts'
import { assignmentActions } from '#lib/agents/work/assignmentActions.ts'
import { readyTodos, resumeHold } from '#lib/agents/work/assignmentProgress.ts'
import { strandedByRestart } from '#lib/agents/work/modelCheck.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { assignmentTerminal, legacyCodexInterruption, unfinishedMission } from '#lib/agents/work/terminalAssignment.ts'
import type { AssignmentRecord, AssignmentGrant, AssignmentRun } from '#lib/agents/work/types.ts'
import { hash } from '#lib/outbox/files.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { sharedModelReady } from '#shared/ai/sharedInference.ts'
import { repairableRequest } from '../inference/rejection.ts'
import { interruptedCodexThread, legacyPublicRead } from '../terminal/jobs.ts'
import {
  failureThreshold,
  type AssignmentObservation,
  type AssignmentProblem,
  type OperationalMonitor,
} from './health.ts'

type Candidate = {
  work: AssignmentRecord
  grant: AssignmentGrant
  runs: AssignmentRun[]
  sample: AssignmentObservation
}

async function codexRecovery(store: AssignmentStore, { work, grant, runs: [last] }: Candidate) {
  if (
    !work.sky.error ||
    last.status !== 'failed' ||
    !last.terminalFailed ||
    !last.sharedModels ||
    !last.interruptedJob ||
    last.modelFailure ||
    Object.keys(last.toolFailures ?? {}).length ||
    !legacyCodexInterruption(last.error)
  )
    return
  // Key the retry to the job, so a second failure with a new run id cannot keep rearming it.
  const recovery = hash(JSON.stringify(['codex-fallback', last.interruptedJob]))
  if (work.history.some((entry) => entry.recoveryKey === recovery)) return
  const journal = assignmentTerminal(store, work, grant.revision, undefined, true)
  const { key, missions } = await journal.recover()
  const mission = missions.at(-1)
  const job = key + '-' + (missions.length - 1)
  if (
    !journal.pending() ||
    mission?.diagnostic ||
    mission?.attempt !== work.assignment!.retries ||
    last.interruptedJob !== hash(job)
  )
    return
  const root = store.agentConfigFile && join(dirname(store.agentConfigFile), 'terminal')
  if (await interruptedCodexThread(job, root)) return recovery
}

async function blockedInlineRead(store: AssignmentStore, item: Candidate) {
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
    if (repairableRequest(model)) record('request', [model.rule, model.field.replace(/\[\d+\]/g, '[]')])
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
    (last.progressDigest &&
      recent.every((r) => r.status === 'completed' && !r.workProgress && r.progressDigest === last.progressDigest))
  )
    record('stalled', sample.subject, recent.length)
}

// An agent may finish several batches between heartbeats. Follow the exact failed run,
// including any interrupted terminal job, through later clean checkpoints of this assignment.
function observeRetry(item: Candidate, watched: { run: string; kind?: AssignmentProblem['kind']; incident: string }) {
  const { sample, runs, work, grant } = item
  sample.retryOf = watched.run
  const index = runs.findIndex((run) => hash(run.id) === watched.run)
  if (index <= 0 || (work.state !== 'active' && work.state !== 'completed') || grant.mode === 'off') return
  const failed = runs[index]
  const queued = work.history.find((entry) => entry.actor === 'sky' && entry.recoveryKey === watched.incident)
  const start = queued?.retryOf ? runs.findIndex((run) => run.id === queued.retryOf) : index
  if (start <= 0) return
  const since = runs.slice(0, Math.min(start, index))
  if (
    failed.ownerAction !== lastOwnerAction(work) ||
    !failed.grantRevision ||
    (failed.grantRevision !== grant.revision && failed.grantRevision !== grant.migratedFrom) ||
    since.some(
      (run) =>
        run.grantRevision !== grant.revision ||
        run.ownerAction !== failed.ownerAction ||
        run.status !== 'completed' ||
        run.terminalFailed ||
        run.error ||
        run.modelFailure ||
        Object.keys(run.toolFailures ?? {}).length,
    )
  )
    return
  const tool = Object.entries(failed.toolFailures ?? {}).find(([, n]) => n >= failureThreshold)?.[0]
  const job = failed.interruptedJob
  const terminal = watched.kind === 'terminal' || watched.kind === 'inline' || !!job
  for (const run of since) {
    const matches =
      (!tool && !job) ||
      run.verifiedMissions?.some((mission) => (!job || mission.job === job) && (!tool || mission.tools.includes(tool)))
    if (run.terminalVerified && matches) {
      sample.proof = 'terminal'
      return
    }
    if (!terminal && run.workProgress) {
      sample.proof = run.workProgress
      return
    }
  }
  // A changed note or an unchecked artifact can precede real work. Give the next
  // batches a chance to prove recovery without counting another poll as an attempt.
  return queued && since.length >= failureThreshold ? 'unproven' : 'checking'
}

async function afterRepair(store: AssignmentStore, repair: WorkstreamRecord) {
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
 * It grants no new authority. The agent worker checks current evidence and budgets again. */
async function queue(
  store: AssignmentStore,
  item: Candidate,
  active: () => Promise<boolean>,
  now: string,
  key: string,
  reason: string,
  verifiedRecovery = false,
) {
  const { work, grant, runs } = item
  if (
    (!verifiedRecovery && !work.sky.error) ||
    work.history.some((entry) => entry.recoveryKey === key) ||
    effortLimit(grant, runs, store.today(), store) ||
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
  store: AssignmentStore,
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
      const grant = await store.getGrant(work.id)
      const item = { work, grant, runs, sample }
      const watching = watched.get(subject)
      const checking = watching && observeRetry(item, watching)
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
        work.assignment!.awaitingGoAhead ||
        !canCommissionMission(work) ||
        !prerequisitesMet(task, records)
      )
        continue
      if (
        (grant.revision !== last.grantRevision && (!grant.migratedFrom || grant.migratedFrom !== last.grantRevision)) ||
        assignmentHold(work, task, grant) ||
        !grant.actionPolicies[draftActivity]
      )
        continue
      // Older supervisors aborted a whole attempt if the model proposed a new objective
      // while its previous job was unfinished. Wake the supervisor once per saved job.
      // It must reconcile the job with current instructions before continuing it.
      if (last.status === 'failed' && last.error === unfinishedMission && !last.modelFailure) {
        const journal = assignmentTerminal(store, work, grant.revision, undefined, true)
        const { key, missions } = await journal.recover()
        if (journal.pending() && !missions.at(-1)?.diagnostic) {
          const recovery = hash(
            JSON.stringify(['pending', key, missions.length, grant.revision, lastOwnerAction(work)]),
          )
          const result = await queue(
            store,
            item,
            active,
            now,
            recovery,
            'Checking the unfinished terminal job against the latest instructions.',
            true,
          )
          if (result) {
            queued.push(result)
            sample.pending = true
            continue
          }
        }
      }
      if (last.ownerAction !== lastOwnerAction(work)) continue
      const codex =
        grant.actionPolicies[draftActivity].activityTitle === task.title && (await codexRecovery(store, item))
      if (codex) {
        if (await ready(false)) {
          const result = await queue(
            store,
            item,
            active,
            now,
            codex,
            'Resuming the interrupted Codex job with Pi available as a fallback.',
          )
          if (result) queued.push(result)
        }
        sample.pending = true
        continue
      }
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
      if (!sample.issue && checking === 'checking') sample.pending = true
      if (!sample.issue && checking === 'unproven') sample.unproven = true
      if (sample.issue || checking === 'checking') candidates.push(item)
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
        true,
      )
      if (result) queued.push(result)
    } catch {
      blocked.push('Could not confirm the repair. Heartbeat will check again.')
    }
  }
  return { queued, blocked }
}
