import { z } from 'zod'
import { hash } from '#lib/outbox/files.ts'
import type { AssignmentView, RequestApp } from '#lib/views/schema.ts'
import { ActivitySchema, type Workstream } from '#lib/workstreams/types.ts'
import type { QuestionCategory } from '#universal/agentRequests.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { RequiredEffect } from './actionOutcome.ts'
import type { AssignmentResource } from './schema.ts'

export const progress = z.strictObject({
  notes: z.string().trim().min(1).max(12000),
  resumeInMinutes: z.number().int().min(0).max(10080).optional(),
  waitForAction: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe('Only when no independent step remains, give the pending broker reference to recheck before resuming.'),
})

const title = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\r\n]+$/)
export const checklist = z
  .array(
    z.strictObject({
      title,
      done: z.boolean(),
      effect: RequiredEffect.optional().describe(
        'For an external outcome record its operation and exact receipt target. Keep proposal and purchase distinct.',
      ),
      blockedBy: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe('Only if required for this to-do, a pending action reference or "owner" for the current question.'),
    }),
  )
  .max(32)

export const verificationCandidate = z.strictObject({
  draft: z.string().trim().min(1).max(24000),
  summary: z.string().trim().min(1).max(1200),
  todos: checklist.optional(),
})

export type AssignmentAnswer = {
  summary: string
  draft: string
  question: string
  category?: QuestionCategory
  app?: RequestApp
  resource?: AssignmentResource
  progress?: z.infer<typeof progress>
  todos?: z.infer<typeof checklist>
  view?: AssignmentView
}

export function resumeHold(work: Workstream, now: string) {
  const saved = work.assignment?.progress
  // A running scheduler can be using the time from before the feedback arrived.
  const latest = work.history.findLast((entry) => ['steer', 'choose', 'progress'].includes(entry.kind))
  if (saved && latest && latest.kind !== 'progress') return
  if (saved && new PlainDateTime(saved.resumeAt).normalize().toString() > new PlainDateTime(now).normalize().toString())
    return saved.summary
}

// Only these scratch to-dos belong to the agent. An agent cannot check off the assigned outcome,
// make a decision, or change someone else's activities through its planning tool.
export function assignmentTodos(work: Workstream) {
  return work.activities.filter(
    (a) =>
      a.assignmentTodo === true &&
      a.kind === 'action' &&
      a.executor === 'sky' &&
      !a.subworkstreamId &&
      !a.outboxId &&
      !a.agentTask &&
      !a.requires.length &&
      !a.artifactIds.length &&
      !a.participation.length &&
      !a.actionVerification &&
      !work.sky?.actionPolicies[a.id] &&
      (a.state === 'ready' || a.state === 'done'),
  )
}

// Evaluate the proposed final state without mutating the work being verified.
export function plannedTodos(work: Workstream, changes?: AssignmentAnswer['todos']) {
  const next = { ...work, activities: work.activities.map((a) => ({ ...a })) }
  if (changes) updateAssignmentTodos(next, changes)
  return assignmentTodos(next).map(({ title, state, assignmentEffect, assignmentWait }) => ({
    title,
    done: state === 'done',
    ...(assignmentEffect && { effect: assignmentEffect }),
    ...(assignmentWait && { blockedBy: assignmentWait }),
  }))
}

export function readyTodos(
  work: Workstream,
  changes?: AssignmentAnswer['todos'],
  pending?: (reference: string) => unknown,
) {
  return plannedTodos(work, changes).filter(
    (t) => !t.done && (!t.blockedBy || (t.blockedBy !== 'owner' && !pending?.(t.blockedBy))),
  )
}

export function updateAssignmentTodos(work: Workstream, changes: z.infer<typeof checklist>) {
  for (const { title, done, effect, blockedBy } of checklist.parse(changes)) {
    // A retried turn refers to the same to-do by its title, even after a restart.
    const id = 'todo-' + hash(title).slice(0, 24)
    const existing = work.activities.find((a) => a.id === id)
    const state = done ? 'done' : 'ready'
    if (existing) {
      if (existing.title === title && assignmentTodos(work).includes(existing)) {
        existing.state = state
        existing.assignmentWait = done ? undefined : blockedBy
        existing.assignmentEffect ??= effect
      }
    } else if ((!done || effect) && !work.activities.some((a) => a.title === title)) {
      work.activities.push(
        ActivitySchema.parse({
          id,
          title,
          executor: 'sky',
          assignmentTodo: true,
          state,
          assignmentWait: done ? undefined : blockedBy,
          assignmentEffect: effect,
        }),
      )
    }
  }
}
