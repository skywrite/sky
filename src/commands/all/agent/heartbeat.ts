import { Command, CommandResult, type CommandArgs, type CommandDescription } from '#commands/mod.ts'
import { runHeartbeat, type HeartbeatResult } from '#lib/agents/autonomy.ts'
import { managedGuest } from '#lib/agents/managedGuest.ts'
import { projectWake, wakeAgentProjects } from '#lib/agents/projectWake.ts'
import { WorkstreamError } from '#lib/workstreams/types.ts'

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
      const maintenance = await maintainGuest(context.automation?.name)
      const result: HeartbeatResult = maintenance
        ? { ...maintenance, deferred: true }
        : await runHeartbeat(context.config, now, context.automation, undefined, {
            wakeProjects: () =>
              managedGuest() ? projectWake(context.config).start(now) : wakeAgentProjects(context.config, now),
          })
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
