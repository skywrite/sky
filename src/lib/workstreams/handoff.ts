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
      'Set a role and success criteria under About me in the agent’s notebook, within 16,000 characters.',
    )
  return text
}

/** The caller holds assignments.lock and has checked the owner request or the agent's current responsibilities.
 * Neither a model nor a shared document can choose the executor, tools, limits or review policy. */
export async function acceptAssignment(
  host: AssignmentHost,
  input: { requestId: string; title: string; brief: string; due?: string; document?: AgentDocument },
  initiative?: { profile: string; heartbeat: string; sourceId: string; reason: string; askFirst: boolean },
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
        outcome: 'Deliver a private draft for the owner to review.',
        assignment: {
          profile,
          ...(input.document && { document: input.document }),
          requestHash,
          retries: 0,
          initiativeSource: initiative?.sourceId,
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
            summary: initiative?.reason ?? 'Assigned for private drafting and review.',
          },
        ],
      },
      at,
      { operationId, identityTime: host.identityTime?.() ?? workstreamIdentityTime() },
    ))
  work = await host.planDay(work.id, draftActivity, store.today(), work.revision)
  await store.configureSky(
    work.id,
    SkySchema.parse({
      mode: 'assist',
      instruction:
        'Work within this assignment. Prepare a private draft or ask the owner for missing facts. Stop for review.',
      reviewEveryHours: 1,
      actionPolicies: {
        [draftActivity]: {
          mode: 'deliverable',
          successCriteria:
            'The private draft addresses the brief and owner feedback, supports claims with supplied facts, invents no quotes, and is ready for the owner to review. Approval and publication are separate.',
        },
      },
    }),
    work.revision,
  )
  return { id: work.id, wake: true }
}
