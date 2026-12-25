import { randomUUID } from 'node:crypto'
import type { AgentDocument } from '#lib/agents/document.ts'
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
  await host.setup?.()
  const at = (host.now ?? workstreamNow)()
  const task = ActivitySchema.parse({
    id: draftActivity,
    title: input.title,
    outcome: input.brief,
    executor: 'sky',
    ...(initiative?.askFirst && {
      state: 'waiting',
      waitingFor: initiative.reason + ' Should I go ahead with “' + input.title + '”?',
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
        outcome: 'Accomplish the assignment, track progress as needed and provide the verified result for review.',
        assignment: {
          profile,
          ...(input.document && { document: input.document }),
          requestHash,
          retries: 0,
          initiativeSource: initiative?.sourceId,
          initiativeNote: initiative?.note,
          repairIncident: initiative?.repairIncident,
          heartbeat: initiative?.heartbeat,
          awaitingGoAhead: initiative?.askFirst || undefined,
        },
        activities: [task],
        history: [
          {
            id: randomUUID(),
            kind: initiative ? 'initiated' : 'assigned',
            at,
            actor: initiative ? 'sky' : 'human',
            summary: initiative?.reason ?? 'Assigned for private work and review.',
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
      mode: 'assist',
      instruction:
        'Manage this assignment within its permissions. Continue useful work independently and return a verified result. Ask for decisions when necessary.',
      reviewEveryHours: 1,
      actionPolicies: {
        [draftActivity]: {
          mode: 'deliverable',
          successCriteria:
            'The private draft or report addresses the brief and owner feedback, supports claims with evidence and invents no quotes. For local actions, document changes, verification and recovery. Approval and publication are separate.',
        },
      },
    }),
    work.revision,
  )
  return { id: work.id, wake: true }
}
