import { z } from 'zod'
import { hash } from '#lib/outbox/files.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { ActivitySchema, type Workstream } from './types.ts'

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
export const checklist = z.array(z.strictObject({ title, done: z.boolean() })).max(32)

export type AssignmentAnswer = {
  summary: string
  draft: string
  question: string
  progress?: z.infer<typeof progress>
  todos?: z.infer<typeof checklist>
}

export function resumeHold(work: Workstream, now: string) {
  const saved = work.assignment?.progress
  // A running scheduler can be using the time from before the feedback arrived.
  if (saved && work.history.findLast((entry) => entry.kind === 'steer' || entry.kind === 'progress')?.kind === 'steer')
    return
  if (saved && new PlainDateTime(saved.resumeAt).normalize().toString() > new PlainDateTime(now).normalize().toString())
    return saved.summary
}

// Only these scratch to-dos belong to the agent. An agent cannot check off the assigned outcome,
// make a decision, or change someone else's activities through its planning tool.
export function projectTodos(work: Workstream) {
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
      !work.sky.actionPolicies[a.id] &&
      (a.state === 'ready' || a.state === 'done'),
  )
}

export function updateProjectTodos(work: Workstream, changes: z.infer<typeof checklist>) {
  for (const { title, done } of checklist.parse(changes)) {
    // A retried turn refers to the same to-do by its title, even after a restart.
    const id = 'todo-' + hash(title).slice(0, 24)
    const existing = work.activities.find((a) => a.id === id)
    const state = done ? 'done' : 'ready'
    if (existing) {
      if (existing.title === title && projectTodos(work).includes(existing)) existing.state = state
    } else if (!done && !work.activities.some((a) => a.title === title)) {
      work.activities.push(ActivitySchema.parse({ id, title, executor: 'sky', assignmentTodo: true, state }))
    }
  }
}
