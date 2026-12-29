import * as path from 'node:path'
import { z } from 'zod'
import {
  dailyEffortLimit,
  awaitingEvidence,
  draftActivity,
  isAssignment,
  isHealthInvestigation,
} from '#lib/agents/work/assignment.ts'
import {
  assignmentCriteria,
  assignmentInstruction,
  assignmentOutcome,
  investigationCriteria,
  proposedApproach,
} from '#lib/agents/work/handoff.ts'
import type { AssignmentResource } from '#lib/agents/work/schema.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import type { AssignmentRecord } from '#lib/agents/work/types.ts'
import { atomicWrite, readOptional, withLock } from '#lib/outbox/files.ts'
import { WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { setConfigValues } from '#shared/config/write.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { currentHeartbeatBrief } from './heartbeatBrief.ts'
import { assignmentLimits } from './managedGuest.ts'
import { migrateBuiltBrief, storedWorkPolicy } from './policyMigration.ts'
import { asksForWebAccess } from './productReview.ts'
import { defaultWorkPolicy } from './workPolicy.ts'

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

// Version 1 froze a policy snapshot. Version 3 removes that snapshot, including when
// upgrading directly from an unversioned store. Version 2 identified resource waits.
const currentVersion = 5
const generatedInstructions = new Set([
  'Work within this assignment. Prepare a private draft or ask the owner for missing facts. Stop for review.',
  'Work within this assignment. Return a private draft or verified work report. Ask for any missing facts.',
  'Manage this assignment within its permissions. Continue useful work independently and return a verified result. Ask for decisions when necessary.',
])
const generatedCriteria = new Set([
  'The private draft addresses the brief and owner feedback, supports claims with supplied facts, invents no quotes, and is ready for the owner to review. Approval and publication are separate.',
  'The private draft or report addresses the brief and owner feedback, supports claims with evidence and invents no quotes. For local actions, document changes, verification and recovery. Approval and publication are separate.',
])

async function migratePreferences(store: AssignmentStore) {
  if (!store.agentConfigFile) return defaultWorkPolicy
  const profile = await readOptional(await store.resolveFile('me/about.md'))
  const current = readSkyConfigFile(store.agentConfigFile)?.parsed.agent
  if (!agentIdentity(current)) return defaultWorkPolicy
  const raw = current?.workPolicy
  const policy =
    raw === undefined
      ? (profile && migrateBuiltBrief(profile)?.policy) || defaultWorkPolicy
      : storedWorkPolicy.parse(raw)
  if (raw?.version !== policy.version)
    setConfigValues([{ path: ['agent', 'workPolicy'], value: policy }], store.agentConfigFile)
  return policy
}

// Structural waits are known even offline. Free-form legacy questions, including
// invitations on completed work, are reviewed on the first active Heartbeat.
function classifyWait(work: WorkstreamRecord) {
  const assignment = work.assignment!
  const task = work.activities.find((a) => a.id === draftActivity)
  if (
    work.state !== 'active' ||
    !task ||
    !awaitingEvidence(task) ||
    assignment.awaitingGoAhead ||
    assignment.requestCategory ||
    (!assignment.resourceWait && !isHealthInvestigation(work))
  )
    return false
  assignment.requestCategory = 'problem'
  return true
}

async function upgradeAssignment(store: AssignmentStore, work: AssignmentRecord, from: number, checkFirst: boolean) {
  const assignment = work.assignment!
  const task = work.activities.find((a) => a.id === draftActivity)
  const grant = await store.getGrant(work.id)
  const policy = grant.actionPolicies[draftActivity]
  const inherited =
    grant.mode === 'assist' &&
    task &&
    policy?.activityTitle === task.title &&
    generatedInstructions.has(grant.instruction) &&
    generatedCriteria.has(policy.successCriteria)
  // The current record schema strips removed fields. Only rewrite records that actually had them.
  const raw = await readOptional(path.join(store.contentRoot, work.path))
  const old = raw && Document.fromMarkdown(raw).yaml.assignment
  let changed = !!old && typeof old === 'object' && ['workPolicy', 'autonomous', 'autoComplete'].some((k) => k in old)
  if (assignment.heartbeat && currentHeartbeatBrief(assignment.heartbeat) !== assignment.heartbeat) {
    assignment.heartbeat = currentHeartbeatBrief(assignment.heartbeat)
    changed = true
  }
  const built = migrateBuiltBrief(assignment.profile)
  if (built) {
    assignment.profile = built.text
    changed = true
    // Only the builder's own unedited start proposal can be released. A plan requested
    // by the owner, revised by a person, or originating in a delivery keeps its hold.
    if (
      built.generatedHold &&
      !checkFirst &&
      inherited &&
      !assignment.initiativeSource &&
      assignment.awaitingGoAhead &&
      work.state === 'active' &&
      task.state === 'waiting' &&
      awaitingEvidence(task) &&
      !task.notes &&
      (task.waitingFor === proposedApproach(work.intent) ||
        task.waitingFor === 'You asked to check the approach first. Should I go ahead with “' + work.title + '”?') &&
      !work.history.some((h) => h.actor === 'human' && h.kind !== 'assigned')
    ) {
      delete assignment.awaitingGoAhead
      task.state = 'ready'
      task.waitingFor = ''
      delete work.sky.waitingFor
    }
  }
  if (from < 2 && task && awaitingEvidence(task) && !assignment.awaitingGoAhead && !assignment.resourceWait) {
    const kind = legacyResource(task.waitingFor)
    if (kind) {
      assignment.resourceWait = { kind }
      changed = true
    }
  }
  if (
    inherited &&
    [
      'Accomplish the assignment, track progress as needed and provide the verified result for review.',
      'Deliver a private draft for the owner to review.',
      'Complete the assignment and deliver a private draft or report for the owner to review.',
    ].includes(work.outcome)
  ) {
    work.outcome = assignmentOutcome
    changed = true
  }
  if (classifyWait(work)) changed = true
  const saved = changed ? await store.put(work, work.revision) : work
  if (inherited) {
    const { revision, ...settings } = grant
    await store.configureSky(
      work.id,
      {
        ...saved.sky,
        ...settings,
        mode: 'drive',
        instruction: assignmentInstruction,
        maxRunsPerDay: grant.maxRunsPerDay === 8 ? undefined : grant.maxRunsPerDay,
        actionPolicies: {
          ...grant.actionPolicies,
          [draftActivity]: { ...policy, successCriteria: assignmentCriteria },
        },
      },
      saved.revision,
      revision,
    )
  }
  return changed || inherited
}

// Version 5 separates the scheduler from Projects. A number alone cannot distinguish
// a generated limit from an owner edit. Match the protected handoff, including its policy.
async function migrateExecution(store: AssignmentStore, work: AssignmentRecord, paused: boolean) {
  const grant = await store.getGrant(work.id)
  const task = work.activities.find((a) => a.id === draftActivity)
  const policy = grant.actionPolicies[draftActivity]
  const investigation = isHealthInvestigation(work)
  const inherited =
    grant.maxRunsPerDay === (investigation ? 8 : 32) &&
    grant.maxRunsPerDay !== assignmentLimits(store.agentConfigFile).runsPerDay &&
    (grant.mode === 'drive' || (grant.mode === 'assist' && investigation)) &&
    work.sky.mode === grant.mode &&
    work.sky.instruction === grant.instruction &&
    grant.instruction === assignmentInstruction &&
    grant.reviewEveryHours === 1 &&
    grant.maxRunsTotal === undefined &&
    task &&
    policy?.activityTitle === task.title &&
    policy.mode === 'deliverable' &&
    policy.successCriteria === (investigation ? investigationCriteria : assignmentCriteria) &&
    Object.keys(grant.actionPolicies).length === 1 &&
    !Object.keys(grant.decisionPolicies).length &&
    (work.sky.maxRunsPerDay === grant.maxRunsPerDay || work.sky.maxRunsPerDay === undefined)
  let changed = false
  const brief = work.assignment?.heartbeat
  if (brief && currentHeartbeatBrief(brief) !== brief) {
    work.assignment!.heartbeat = currentHeartbeatBrief(brief)
    changed = true
  }
  if (paused && work.state === 'active') {
    work.state = 'paused'
    changed = true
  }
  if (inherited || grant.maxRunsPerDay === undefined) {
    if (work.sky.error === dailyEffortLimit) {
      delete work.sky.error
      changed = true
    }
    if (work.sky.lastSummary === dailyEffortLimit) {
      work.sky.lastSummary = work.assignment?.progress?.summary
      changed = true
    }
  }
  if (inherited) {
    const { revision, ...settings } = grant
    const saved = changed ? await store.put(work, work.revision) : work
    await store.configureSky(work.id, { ...saved.sky, ...settings, maxRunsPerDay: undefined }, saved.revision, revision)
    return true
  }
  if (changed) await store.put(work, work.revision)
  return changed
}

// Allow a worker to continue only the records that completed a partial upgrade.
// The service still retries migration and leaves the version checkpoint untouched.
export class PartialAgentUpgrade extends WorkstreamError {
  constructor(
    readonly ready: ReadonlySet<string>,
    count: number,
  ) {
    super('Could not update ' + count + ' records. Check Work. The agent update will retry.')
  }
}

const checkpoint = z.object({ version: z.number().int().nonnegative() })

/** Called only in an agent's own runtime. Never use a Git SHA as a data version. */
export async function migrateAgentState(store: AssignmentStore) {
  const file = path.join(store.stateDir, 'agent-migrations.json')
  async function version() {
    const raw = await readOptional(file)
    return raw === undefined ? 0 : checkpoint.parse(JSON.parse(raw)).version
  }
  if ((await version()) >= currentVersion) return 0
  return withLock(path.join(store.stateDir, 'assignments.lock'), async () => {
    const from = await version()
    if (from >= currentVersion) return 0
    const { items, errors } = await store.report()
    let updated = 0
    let failed = errors.length
    const ready = new Set<string>()
    const paused = (await store.legacyAssignmentsPaused?.()) ?? false
    const policy = from < 3 ? await migratePreferences(store) : undefined
    for (const work of items) {
      if (!isAssignment(work) || !['active', 'paused', 'completed'].includes(work.state)) continue
      try {
        // Older handoffs stored a cap. A new assignment arriving before the first
        // scheduled check must not inherit a pause from an unrelated automation.
        const transferPause = paused && work.sky.maxRunsPerDay !== undefined
        let changed = false
        if (policy && work.state !== 'completed' && !isHealthInvestigation(work)) {
          changed = !!(await upgradeAssignment(store, work, from, policy.checkFirst))
        } else if (classifyWait(work)) {
          await store.put(work, work.revision)
          changed = true
        }
        if (work.state !== 'completed') {
          const item = changed ? await store.get(work.id) : work
          if (item && isAssignment(item) && (await migrateExecution(store, item, transferPause))) changed = true
        }
        ready.add(work.id)
        if (changed) updated++
      } catch {
        failed++
      }
    }
    if (failed) throw new PartialAgentUpgrade(ready, failed)
    await atomicWrite(file, JSON.stringify({ version: currentVersion, from, updated }))
    return updated
  })
}
