import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  assignmentHold,
  awaitingEvidence,
  draftActivity,
  repairIncident,
  workRequest,
} from '#lib/agents/work/assignment.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { assignmentTerminal } from '#lib/agents/work/terminalAssignment.ts'
import { hash, withLock } from '#lib/jobs/files.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { changeQuestion, changeReason, isReadOnlyDiagnosis } from './diagnosis.ts'

// A healthy service cannot settle a decision about actual changes, a partial write,
// a rollback, or owner approval. Only recheck a read-only diagnosis that lost its proof.
export async function revisitDiagnosis(
  store: AssignmentStore,
  work: WorkstreamRecord,
  now: string,
  active: () => Promise<boolean>,
) {
  const sky = work.sky
  const incident = repairIncident(work)
  const task = work.activities.find((a) => a.id === draftActivity)
  const read = store.operationStatus
  if (
    !sky ||
    !incident ||
    !read ||
    !task ||
    work.state !== 'active' ||
    sky.error ||
    !awaitingEvidence(task) ||
    workRequest(work)?.withdrawal ||
    task.actionVerification ||
    task.subworkstreamId ||
    task.notes ||
    work.assignment?.approvedDigest ||
    work.assignment?.completedDigest ||
    work.assignment?.awaitingGoAhead ||
    work.history.some((h) => h.actor === 'human' && h.kind !== 'approveApproach')
  )
    return
  const grant = await store.getGrant(work.id)
  if (grant.mode !== 'drive' || assignmentHold(work, task, grant)) return
  const recoveryKey = hash(JSON.stringify(['diagnosis', incident, task.waitingFor]))
  if (work.history.some((h) => h.recoveryKey === recoveryKey)) return
  return withLock(
    join(store.stateDir, work.id + '.run.lock'),
    async () => {
      if ((await store.runs(work)).some((run) => run.status === 'running')) return
      const { missions } = await assignmentTerminal(store, work, grant.revision, undefined, true).recover()
      const result = missions[0]?.result
      if (!result || !isReadOnlyDiagnosis(missions)) return
      // Only retire a question the repair workflow issued for this recorded stage.
      const legacySuffix = ' Please review the evidence and any changes before authorizing further work.'
      const prior = (result.outstanding[0] || result.report).slice(0, 600)
      const legacy = result.outcome === 'partial' && task.waitingFor === prior + legacySuffix
      const missing =
        task.waitingFor.startsWith('Could not verify the diagnosis.') ||
        task.waitingFor.endsWith('Can you confirm the original result or restore its history?')
      const outputOnly = missions.some(({ result, verificationOf }) => {
        if (!result?.changes.length) return false
        const reason = verificationOf ? changeReason.verification : changeReason.diagnosis
        return task.waitingFor === reason + legacySuffix || task.waitingFor === reason + ' ' + changeQuestion
      })
      if (!legacy && !missing && !outputOnly) return
      const status = await read(incident)
      if (status.state !== 'recovered' || !(await active())) return
      const summary = status.evidence + ' Rechecking the diagnosis against the recovered operation.'
      work.history.push({
        id: randomUUID(),
        actor: 'sky',
        kind: 'recheck',
        at: now,
        activityId: task.id,
        summary,
        recoveryKey,
        inReplyTo: task.waitingFor,
        requestChange: {
          id: recoveryKey,
          action: 'withdraw',
          category: 'problem',
          source: incident,
          quote: status.evidence,
        },
      })
      task.state = 'ready'
      task.waitingFor = ''
      delete sky.waitingFor
      delete work.assignment!.requestCategory
      sky.lastSummary = summary
      work.updated = now
      await store.commitRunEffect(work, work.revision, grant.revision)
      return summary
    },
    false,
  )
}
