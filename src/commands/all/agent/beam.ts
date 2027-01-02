import { Arg, Flag, Command, CommandResult, type CommandArgs, type CommandDescription } from '#commands/mod.ts'
import type { Direction } from '#lib/agents/beam/transfer.ts'

export function beamDirection(args: Record<string, unknown>): Direction | undefined {
  const flags = Object.keys(args).filter((key) => key !== '_')
  if (flags.length !== 1) return
  if (args.to === 'local') return 'local'
  if (args.back === true) return 'back'
  if (args.recover === true) return 'recover'
}

export default class AgentBeam extends Command {
  static override description: CommandDescription = {
    name: 'agent:beam',
    description: 'Move an idle or stopped agent to another local SmolVM and keep its original disk.',
    descriptionLong: [
      'Sky transfers the guest home and locked Flox tools, reuses the notebook and data folders, and preserves the power state.',
      'System packages installed separately on Ubuntu stay on the old disk.',
    ],
    usage: ['sky agent:beam atlas --to local', 'sky agent:beam atlas --back', 'sky agent:beam atlas --recover'],
    params: {
      agent: Arg.string('Agent key from its Sky URL'),
      to: Flag.string('Use local for a fresh Ubuntu VM on this Mac.', { optional: true }),
      back: Flag.bool('Carry the current files and tools back to the previous local VM.', { default: false }),
      recover: Flag.bool('Restore the original disk after an interrupted transfer.', { default: false }),
    },
  }

  async run({ rawArgs, context }: CommandArgs): Promise<CommandResult> {
    const key = rawArgs._[1]
    const direction = beamDirection(rawArgs)
    if (!direction || !key || rawArgs._.length !== 2)
      return CommandResult.fail('Supply one agent key and exactly one of --to local, --back or --recover.')
    try {
      const { beam } = await import('#lib/agents/beam/mod.ts')
      const result = await beam(context.config, key, direction, (message) => context.output.log(message))
      const action = direction === 'recover' ? 'Recovered' : direction === 'back' ? 'Returned' : 'Moved'
      const power = result.running ? 'running' : 'stopped'
      context.output.log(action + ' ' + key + '. The VM is ' + power + '.')
      if ('snapshot' in result)
        context.output.log('Local snapshot ' + result.snapshot + '. Return with sky agent:beam ' + key + ' --back.')
      return CommandResult.success(result)
    } catch (error) {
      return CommandResult.fail(
        'Could not beam ' + key + '. ' + (error instanceof Error ? error.message : 'Check the VM and retry.'),
      )
    }
  }
}
