import * as path from 'node:path'
import { z } from 'zod'
import { atomicWrite, readOptional, withLock } from '#lib/outbox/files.ts'
import {
  assignmentPolicySnapshot,
  awaitingEvidence,
  draftActivity,
  isAssignment,
  isHealthInvestigation,
} from '#lib/workstreams/assignment.ts'
import type { WorkstreamStore } from '#lib/workstreams/store.ts'
import { WorkstreamError, type AssignmentResource, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { asksForWebAccess } from './productReview.ts'

// Only the old supervisor wrote resource requests as plain questions. Never infer consent,
// an owner response, or permission to use a signed-in browser from that text.
function legacyResource(question: string): AssignmentResource | undefined {
  if (
    /\b(?:sign[ -]?in|log[ -]?in|account|password|credentials?|checkout|purchase|pay|buy|send|submit|publish|delete|move|trash|approve|denied|rejected)\b/i.test(
      question,
    )
  )
    return
  if (
    asksForWebAccess(question) &&
    /\b(?:public|research|read|look up|check|price|stock|listing|open websites?)\b/i.test(question)
  )
    return 'publicPage'
  if (/\b(?:link|connect|share|read|access)\b[^?\n]{0,80}\bfolder\b/i.test(question)) return 'linkedFolder'
}

// Append steps in order. Each must be safe to replay after a crash between a project
// write and the checkpoint. Grants, registration settings and notebook files stay separate.
const migrations = [
  function snapshotPolicy(work: WorkstreamRecord) {
    const assignment = work.assignment!
    if (assignment.workPolicy) return false
    assignment.workPolicy = assignmentPolicySnapshot(assignment)
    return true
  },
  function identifyResourceWaits(work: WorkstreamRecord) {
    const assignment = work.assignment!
    const task = work.activities.find((a) => a.id === draftActivity)
    if (!task || !awaitingEvidence(task) || assignment.awaitingGoAhead || assignment.resourceWait) return false
    const kind = legacyResource(task.waitingFor)
    if (!kind) return false
    assignment.resourceWait = { kind }
    return true
  },
]

const checkpoint = z.object({ version: z.number().int().nonnegative() })

/** Called only in an agent's own runtime. Never use a Git SHA as a data version. */
export async function migrateAgentState(store: WorkstreamStore) {
  const file = path.join(store.stateDir, 'agent-migrations.json')
  async function version() {
    const raw = await readOptional(file)
    return raw === undefined ? 0 : checkpoint.parse(JSON.parse(raw)).version
  }
  if ((await version()) >= migrations.length) return 0
  return withLock(path.join(store.stateDir, 'assignments.lock'), async () => {
    const from = await version()
    if (from >= migrations.length) return 0
    const { items, errors } = await store.report()
    let updated = 0
    let failed = errors.length
    const pending = migrations.slice(from)
    for (const work of items) {
      if (!isAssignment(work) || isHealthInvestigation(work) || work.state !== 'active') continue
      let changed = false
      for (const migrate of pending) if (migrate(work)) changed = true
      if (!changed) continue
      try {
        await store.put(work, work.revision)
        updated++
      } catch {
        failed++
      }
    }
    if (failed)
      throw new WorkstreamError(
        'Could not update ' + failed + ' project records. Check Projects. The agent update will retry.',
      )
    await atomicWrite(file, JSON.stringify({ version: migrations.length, from, updated }))
    return updated
  })
}
