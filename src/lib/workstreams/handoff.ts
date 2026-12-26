import { randomUUID } from 'node:crypto'
import type { AgentDocument } from '#lib/agents/document.ts'
import { assignmentLimits, workPolicy } from '#lib/agents/managedGuest.ts'
import { hash, readOptional } from '#lib/outbox/files.ts'
import { assignmentPrefix, draftActivity } from './assignment.ts'
import { workstreamIdentityTime } from './identities.ts'
import { workstreamNow, type WorkstreamStore } from './store.ts'
import { ActivitySchema, SkySchema, WorkstreamError, type WorkstreamRecord } from './types.ts'

export type AssignmentHost = {
  store: WorkstreamStore
  planDay: (id: string, activityId: string, day: string, revision: string) => Promise<WorkstreamRecord>
  now?: () => string
  identityTime?: () => string
  setup?: () => Promise<unknown>
}

export async function agentProfile(store: WorkstreamStore) {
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
  return text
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
  const policy = existing?.assignment?.workPolicy ?? workPolicy(profile, store.agentConfigFile)
  const autonomous = existing
    ? !!existing.assignment?.autonomous
    : policy.autonomous && initiative?.sourceId !== 'health'
  const askFirst = initiative?.askFirst || policy.checkFirst
  await host.setup?.()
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
        outcome: 'Accomplish the assignment, track progress as needed and provide the verified result.',
        assignment: {
          profile,
          workPolicy: { ...policy, autonomous, checkFirst: askFirst },
          ...(autonomous && { autonomous, autoComplete: policy.autoComplete }),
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
            summary:
              initiative?.reason ??
              (autonomous ? 'Assigned within existing permissions.' : 'Assigned for private work and review.'),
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
    SkySchema.parse({
      mode: autonomous ? 'drive' : 'assist',
      ...(autonomous && { maxRunsPerDay: assignmentLimits(true, store.agentConfigFile).runsPerDay }),
      instruction:
        'Manage this assignment within its permissions. Continue useful work independently and return a verified result. Ask for decisions when necessary.',
      reviewEveryHours: 1,
      actionPolicies: {
        [draftActivity]: {
          mode: 'deliverable',
          successCriteria: autonomous
            ? 'Satisfy the entire brief and owner feedback. Support claims with evidence. Confirm external actions with broker receipts. Document local changes, checks and recovery. Honor all review requirements.'
            : 'The private draft or report addresses the brief and owner feedback, supports claims with evidence and invents no quotes. For local actions, document changes, verification and recovery. Approval and publication are separate.',
        },
      },
    }),
    work.revision,
  )
  return { id: work.id, wake: true }
}
