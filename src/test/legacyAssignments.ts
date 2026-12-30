import { migrateAgentState, PartialAgentUpgrade } from '#lib/agents/migrations.ts'
// Construct pre-migration Work histories for regression tests. The guest never schedules these runs.
import {
  attention,
  runAssignment,
  type RunAssignmentOptions,
  type AssignmentWorkReport,
} from '#test/legacyWork/runner.ts'
import { runAgentWorkload, type AgentWorkload } from '#test/legacyWork/workload.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'

export async function runAgentAssignments(
  options: Omit<RunAssignmentOptions, 'id' | 'trigger' | 'selection'> & {
    agentWorkload: () => AgentWorkload | undefined
    limit?: number
    maxDurationMs?: number
    clock?: () => number
    trigger?: 'context' | 'scheduled'
    appsOnly?: boolean
  },
): Promise<AssignmentWorkReport> {
  const result: AssignmentWorkReport = {
    outcome: 'nothing',
    considered: 0,
    reviewed: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  }
  const agent = options.agentWorkload()
  if (!agent || !(await agent.enabled())) return result
  let upgraded: ReadonlySet<string> | undefined
  try {
    await migrateAgentState(options.store)
  } catch (error) {
    if (!(error instanceof PartialAgentUpgrade)) throw error
    upgraded = error.ready
    result.errors.push({ id: 'upgrade', message: error.message })
    result.failed++
  }
  const now = new PlainDateTime(options.now).normalize().toString()
  await runAgentWorkload({
    agent,
    current: options.agentWorkload,
    upgraded,
    store: options.store,
    now,
    limit: options.limit,
    maxDurationMs: options.maxDurationMs,
    clock: options.clock,
    appsOnly: options.appsOnly,
    result,
    run: (id, selection) => runAssignment({ ...options, id, selection, trigger: options.trigger ?? 'scheduled' }),
    attention: (id, reason) => attention(options.store, id, now, reason),
  })
  result.outcome = result.failed ? 'failed' : result.reviewed ? 'acted' : 'nothing'
  return result
}
