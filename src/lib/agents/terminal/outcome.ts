import { z } from 'zod'

const items = z.array(z.string().trim().min(1).max(2000)).max(20)
export const terminalResult = z.strictObject({
  outcome: z.enum(['completed', 'partial', 'blocked', 'failed']),
  report: z.string().trim().min(1).max(12000),
  evidence: items,
  changes: items,
  rollback: z.string().trim().min(1).max(2000).optional(),
  checks: items,
  outstanding: items,
})
export type TerminalResult = z.infer<typeof terminalResult>

export function missingChecks(result: TerminalResult) {
  return [
    ...(!result.checks.length ? ['Run a concrete check and record its result in checks.'] : []),
    ...(!result.evidence.length ? ['Cite what you observed and where in evidence.'] : []),
    ...result.outstanding,
  ]
}

export function checked(result?: TerminalResult) {
  return result?.outcome === 'completed' && !missingChecks(result).length
}

export const reportRules = [
  'Report the outcome of the investigation itself. Discovering an unsafe migration can be a completed investigation.',
  'Include concrete facts and paths in evidence. Include verification results in checks. List unfinished checks in outstanding.',
  'List all changes you made, including deliberate writes to temporary files. Mention automatic command output logs only in the report. Leave changes empty if nothing else changed.',
  'For a repair, describe how to undo your changes in rollback.',
  'For completed missions outstanding MUST be empty. Put observations, caveats and later work outside the requested scope in report instead.',
  'Use completed only for a verified result. Use partial for unfinished work, blocked for a restriction, failed for an unsuccessful attempt.',
].join(' ')

export const reporting =
  'End by calling finish_mission alone with the structured result. Do not end with ordinary prose. ' + reportRules

/** Legacy prose and malformed or truncated reports remain useful evidence, never proof of completion. */
export function incomplete(report: string): TerminalResult {
  return {
    outcome: 'partial',
    report: report.slice(0, 12000),
    evidence: [],
    changes: [],
    checks: [],
    outstanding: ['No complete structured outcome. Inspect the existing work before proceeding.'],
  }
}

export function observedOutcome(result: TerminalResult, observed: boolean, lastFailed: boolean): TerminalResult {
  if (result.outcome !== 'completed') return result
  const gaps = missingChecks(result)
  if (lastFailed) gaps.unshift('The last tool call failed. Investigate the failure and verify the result again.')
  else if (!observed) gaps.unshift('No tool succeeded. Inspect the actual state with a tool before reporting success.')
  if (!gaps.length) return result
  return {
    ...result,
    outcome: 'partial',
    outstanding: gaps.slice(0, 20),
  }
}
