import { Command, CommandResult, type CommandArgs, type CommandDescription } from '#commands/mod.ts'
import type * as Config from '#config'
import { runHeartbeat, type HeartbeatResult } from '#lib/agents/autonomy.ts'
import { WorkstreamError } from '#lib/workstreams/types.ts'

const WAKE_SCAN_LIMIT = 2
const WAKE_SCAN_BUDGET_MS = 2 * 60_000

/** Wake Projects to advance assignments when Heartbeat queues work or new messages match waiting work. */
export async function wakeAgentProjects(config: typeof Config, now: string) {
  const { scanWorkstreams } = await import('#lib/workstreams/runner.ts')
  const { createWorkstreamsRuntime } = await import('#lib/workstreams/runtime.ts')
  const runtime = createWorkstreamsRuntime(config)
  if ((await runtime.automation())?.status !== 'active') return
  return scanWorkstreams({
    ...runtime,
    now,
    assignmentsOnly: true,
    limit: WAKE_SCAN_LIMIT,
    maxDurationMs: WAKE_SCAN_BUDGET_MS,
  })
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'agent:heartbeat': { params: Record<string, never>; result: HeartbeatResult }
  }
}

export default class AgentHeartbeat extends Command {
  static override description: CommandDescription = {
    name: 'agent:heartbeat',
    description: 'Check the agent’s responsibilities and shared material for timely private work.',
    usage: ['sky agent:heartbeat', 'sky automations:run heartbeat'],
  }

  async run({ context }: CommandArgs): Promise<CommandResult<HeartbeatResult>> {
    try {
      const now = context.systemNow.toUTC().normalize().plainDateTime.toString()
      const { maintainGuest } = await import('#lib/agents/maintenance/runtime.ts')
      const result =
        (await maintainGuest(context.automation?.name)) ??
        (await runHeartbeat(context.config, now, context.automation, undefined, {
          wakeProjects: () => wakeAgentProjects(context.config, now),
        }))
      context.output.log(result.message)
      return CommandResult.success(result, result.message)
    } catch (error) {
      return CommandResult.fail(
        error instanceof WorkstreamError
          ? error.message
          : 'Heartbeat could not check for work. Review its automation and the agent’s notebook files, then retry.',
      )
    }
  }
}
