import { Command, CommandResult } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription } from '#commands/mod.ts'
import { scanWorkstreams, type WorkstreamScanReport } from '#lib/workstreams/runner.ts'
import { createWorkstreamsRuntime } from '#lib/workstreams/runtime.ts'

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'workstreams:scan': { params: Record<string, never>; result: WorkstreamScanReport }
  }
}

// Bound each scheduled pass so workstreams:scan yields back to the automation scheduler
// and lets agent:heartbeat and other due charters interleave without starvation.
const SCHEDULED_SCAN_LIMIT = 2
const SCHEDULED_SCAN_BUDGET_MS = 2 * 60_000

export default class WorkstreamsScan extends Command {
  static override description: CommandDescription = {
    name: 'workstreams:scan',
    description: 'Review entrusted projects when context changes or agreed reviews and reports are due.',
    usage: ['sky workstreams:scan'],
  }

  async run({ context }: CommandArgs): Promise<CommandResult<WorkstreamScanReport>> {
    const runtime = createWorkstreamsRuntime(context.config)
    const result = await scanWorkstreams({
      ...runtime,
      now: context.systemNow.toUTC().normalize().plainDateTime.toString(),
      limit: SCHEDULED_SCAN_LIMIT,
      maxDurationMs: SCHEDULED_SCAN_BUDGET_MS,
    })
    const message = result.failed
      ? `Reviewed ${result.reviewed} projects; ${result.failed} need attention.`
      : result.reviewed
        ? `Reviewed ${result.reviewed} projects and recorded the results.`
        : 'No project review is due.'
    context.output.log(message)
    return result.failed ? CommandResult.fail(message, result) : CommandResult.success(result, message)
  }
}
