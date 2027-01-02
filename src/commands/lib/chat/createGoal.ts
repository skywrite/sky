import * as path from 'node:path'
import { tool } from 'ai'
import type { FormatApprovalFn } from '#commands/lib/AIChatTool.ts'
import { GoalInput } from '#shared/models/Goal/input.ts'
import { activeGoalsDir } from '#shared/models/Goal/paths.ts'
import { goalHref } from '../../../web/client/future/routes.ts'

const inputSchema = GoalInput.extend({
  title: GoalInput.shape.title.regex(/^[^\r\n]+$/, 'Keep the goal to one line.').describe('One outcome to pursue.'),
  category: GoalInput.shape.category.default('Personal'),
  due: GoalInput.shape.due.describe('Deadline in YYYY-MM-DD. Omit when the user gave no date.'),
  why: GoalInput.shape.why.describe('Why this matters to the user, in their words. Omit if unstated.'),
})

export const goalApprovals = { create_goal: 'user-approval' } as const

export const formatGoalApproval: FormatApprovalFn = (input, output) => {
  const goal = inputSchema.parse(input)
  output.log(goal.title)
  output.log('')
  output.log(`${goal.category} goal · ${goal.due ? `Due ${goal.due}` : 'No deadline'}`)
  if (goal.why) {
    output.log('')
    output.log(goal.why)
  }
}

/** Both Chat hosts use Future's write so the goal is immediately available in the live notebook. */
export function createGoalTool(
  config: { PORT_SERVER: number; DIR_GOALS: string },
  onCreatedDocuments: (paths: string[]) => void,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  return tool({
    description:
      'Create one active goal in Future when the user asks to set or save a goal. The user reviews the fields before saving. Sky automatically logs creation in Done Today. For brainstorming or questions, discuss the goal without creating it. On success, link the returned href.',
    inputSchema,
    execute: async (input, call) => {
      call.abortSignal?.throwIfAborted()
      const goal = inputSchema.parse(input)
      // A lost response may follow a successful write. Retrying could create a second, numbered goal.
      const uncertain = {
        success: false,
        retryable: false,
        error: `Could not confirm whether “${goal.title}” was saved. Check Goals in Future before trying again.`,
        href: '/future',
      }
      const response = await request(`http://localhost:${config.PORT_SERVER}/future/_api/goals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(goal),
        signal: call.abortSignal,
        redirect: 'error',
      }).catch(() => null)
      if (!response) return uncertain
      const result = await response.json().catch(() => null)
      if (!response.ok && typeof result?.message === 'string')
        return { success: false, error: `Could not save “${goal.title}”. ${result.message}` }
      const name = result?.name
      if (!response.ok || typeof name !== 'string' || !name || path.basename(name) !== name) return uncertain
      onCreatedDocuments([path.join(activeGoalsDir(config.DIR_GOALS), `${name}.md`)])
      return {
        success: true,
        name,
        title: goal.title,
        category: goal.category,
        due: goal.due ?? null,
        href: goalHref(name),
      }
    },
  })
}
