import type { CommandResult } from '#commands/mod.ts'
import type { RunOutcome } from '#shared/models/Automation/state.ts'

export type AutomationOutcome = {
  outcome: RunOutcome
  message?: string
  /** This pass did not retry the operation being monitored, even if it did other work. */
  deferred?: true
}

/** Commands may report a quiet pass explicitly; old commands retain success => acted. */
export function commandOutcome(result: CommandResult): AutomationOutcome {
  const data = result.data
  const declared = data && typeof data === 'object' && 'outcome' in data ? data.outcome : undefined
  const outcome =
    result.status !== 'success'
      ? 'failed'
      : declared === 'nothing'
        ? 'nothing'
        : declared === 'failed'
          ? 'failed'
          : 'acted'
  const deferred = !!data && typeof data === 'object' && 'deferred' in data && data.deferred === true
  return { outcome, ...(result.message ? { message: result.message } : {}), ...(deferred && { deferred: true }) }
}
