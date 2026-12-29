import { randomUUID } from 'node:crypto'
import type { AgentDocument } from '#lib/agents/document.ts'
import { workPolicy } from '#lib/agents/managedGuest.ts'
import { migrateBuiltBrief } from '#lib/agents/policyMigration.ts'
import { hash, readOptional } from '#lib/outbox/files.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { ActivitySchema, WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { assignmentPrefix, draftActivity, repairIncident } from './assignment.ts'
import { AssignmentSettings } from './schema.ts'
import type { AssignmentStore } from './store.ts'

export const assignmentInstruction =
  'Pursue the outcome independently, verify results, and keep working on other items while a decision is pending.'
export const assignmentCriteria =
  'Satisfy the entire brief and owner feedback. Support claims with evidence. Confirm external actions with broker receipts. Document local changes, checks and recovery. Honor all review requirements.'
export const investigationCriteria = 'Diagnose and verify the reported issue within the investigation instructions.'
export const assignmentOutcome = 'Accomplish the assignment, track progress as needed and provide the verified result.'

export type AssignmentHost = {
  store: AssignmentStore
  planDay: (id: string, activityId: string, day: string, revision: string) => Promise<WorkstreamRecord>
  now?: () => string
  identityTime?: () => string
  assignmentsActive?: () => Promise<boolean>
  wakeAssignments?: (id?: string) => Promise<unknown>
  heartbeat?: () => Promise<import('../heartbeat.ts').Heartbeat | undefined>
  wakeAgent?: () => Promise<unknown>
}

export async function agentProfile(store: AssignmentStore) {
  const text = (
    await store
      .resolveFile('me/about.md')
      .then(readOptional)
      .catch(() => undefined)
  )?.trim()
  if (!text || text.length > 16000)
    throw new WorkstreamError(
      'Set a role and success criteria under About Me in the agent’s notebook, within 16,000 characters.',
    )
  // App updates can precede the separate notebook migration.
  return migrateBuiltBrief(text)?.text ?? text
}

export function proposedApproach(brief: string, reason?: string, feedback?: string) {
  return [
    reason?.slice(0, 400),
    'Proposed approach for “' + brief.slice(0, 700) + '”',
    feedback && 'Apply your revision first — ' + feedback.slice(0, 650),
    'I’ll check the available sources and permissions, work through one example, share the result for feedback, then continue and verify the remaining work. Separate approvals still apply.',
    'Choose “Approve approach” to start. Replies only revise this plan.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The caller holds assignments.lock and has checked the owner request or the agent's current responsibilities.
 * Neither a model nor a shared document can choose the executor, tools, limits or review policy. */
export async function acceptAssignment(
  host: AssignmentHost,
  input: { requestId: string; title: string; brief: string; due?: string; document?: AgentDocument },
  initiative?: {
    profile: string
    heartbeat: string
    sourceId: string
    note?: string
    reason: string
    askFirst: boolean
    repairIncident?: string
  },
) {
  const { store } = host
  const operationId = assignmentPrefix + input.requestId
  const requestHash = hash(JSON.stringify(input))
  const existing = await store.getByCreationOperation(operationId)
  if (existing && existing.assignment?.requestHash !== requestHash)
    throw new WorkstreamError('This request was already used for another brief. Refresh before starting new work.')
  // A response lost after acceptance must never reactivate a revoked grant.
  if (existing && (await store.getGrant(existing.id)).revision !== hash('')) return { id: existing.id, wake: false }
  const profile = existing?.assignment?.profile ?? initiative?.profile ?? (await agentProfile(store))
  const investigation = initiative?.sourceId === 'health'
  const askFirst = existing
    ? !!existing.assignment?.awaitingGoAhead
    : initiative?.askFirst || workPolicy(store.agentConfigFile).checkFirst
  const at = (host.now ?? workstreamNow)()
  const task = ActivitySchema.parse({
    id: draftActivity,
    title: input.title,
    outcome: input.brief,
    executor: 'sky',
    ...(askFirst && {
      state: 'waiting',
      waitingFor: proposedApproach(input.brief, initiative?.reason),
    }),
    due: input.due,
  })
  let work =
    existing ??
    (await store.create(
      {
        title: input.title,
        intent: input.brief,
        due: input.due,
        outcome: assignmentOutcome,
        assignment: {
          profile,
          ...(input.document && { document: input.document }),
          requestHash,
          retries: 0,
          initiativeSource: initiative?.sourceId,
          initiativeNote: initiative?.note,
          repairIncident: initiative?.repairIncident,
          heartbeat: initiative?.heartbeat,
          awaitingGoAhead: askFirst || undefined,
        },
        activities: [task],
        history: [
          {
            id: randomUUID(),
            kind: initiative ? 'initiated' : 'assigned',
            at,
            actor: initiative ? 'sky' : 'human',
            summary: initiative?.reason ?? 'Assigned within existing permissions.',
          },
        ],
      },
      at,
      { operationId, identityTime: host.identityTime?.() ?? workstreamIdentityTime() },
    ))
  // A failed day write can be the very reason this investigation exists.
  if (initiative?.sourceId !== 'health') work = await host.planDay(work.id, draftActivity, store.today(), work.revision)
  await store.configureSky(
    work.id,
    AssignmentSettings.parse({
      // Only a monitor-created incident has a service receipt that can close its private report.
      mode:
        investigation && !(repairIncident(work) && workPolicy(store.agentConfigFile).autoComplete) ? 'assist' : 'drive',
      instruction: assignmentInstruction,
      reviewEveryHours: 1,
      actionPolicies: {
        [draftActivity]: {
          mode: 'deliverable',
          successCriteria: investigation ? investigationCriteria : assignmentCriteria,
        },
      },
    }),
    work.revision,
  )
  return { id: work.id, wake: true }
}
