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

export function checked(result?: TerminalResult) {
  return (
    result?.outcome === 'completed' &&
    result.checks.length > 0 &&
    result.evidence.length > 0 &&
    !result.outstanding.length
  )
}

export const reporting = [
  'End by calling finish_mission alone with the structured result. Do not end with ordinary prose.',
  'Report the outcome of the investigation itself. Discovering an unsafe migration can be a completed investigation.',
  'Include concrete facts and paths in evidence. Include verification results in checks. List unfinished checks in outstanding.',
  'For a repair, describe how to undo your changes in rollback.',
  'For completed missions outstanding MUST be empty. Put observations, caveats and later work outside the requested scope in report instead.',
  'Use completed only for a verified result. Use partial for unfinished work, blocked for a restriction, failed for an unsuccessful attempt.',
].join(' ')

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
  if (observed && !lastFailed && result.checks.length && result.evidence.length && !result.outstanding.length)
    return result
  return {
    ...result,
    outcome: 'partial',
    outstanding: result.outstanding.length
      ? result.outstanding
      : ['The run lacks a successful observation or a verification result.'],
  }
}
