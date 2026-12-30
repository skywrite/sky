import { z } from 'zod'
import { instructions, generateOngoingWork, type AgentWorkContext } from '#lib/agents/work/ai.ts'
import type { AssignmentChecks } from '#lib/agents/work/assignmentChecks.ts'
import { checklist, progress, type AssignmentAnswer } from '#lib/agents/work/assignmentProgress.ts'
import { AssignmentResource } from '#lib/agents/work/schema.ts'
import { questionCategories } from '#universal/agentRequests.ts'
import { superviseAssignment } from './assignmentLoop.ts'

const AssignmentResult = z.object({
  summary: z.string().trim().min(1).max(1200),
  draft: z.string().trim().max(24000),
  question: z.string().trim().max(1000),
  category: z.enum(questionCategories).optional(),
  resource: AssignmentResource.optional(),
  progress: progress.optional(),
  todos: checklist.optional(),
})

export async function draftAssignment(
  context: AgentWorkContext,
  signal: AbortSignal,
  checks?: AssignmentChecks,
): Promise<AssignmentAnswer> {
  if (checks) return superviseAssignment(context, signal, checks, await instructions('agent-supervise'))
  return generateOngoingWork('agent-supervise', AssignmentResult, context, signal)
}
