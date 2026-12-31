import { Arg, Flag, Command, CommandResult, type CommandArgs, type CommandDescription } from '#commands/mod.ts'
import { installPackages, terminalGuest } from '#lib/agents/terminal/mod.ts'

export default class SoftwareInstall extends Command {
  static override description: CommandDescription = {
    name: 'software:install',
    description: 'Install portable tools or Ubuntu dependencies in this managed Sky agent VM',
    params: {
      package: Arg.string('One or more exact names, such as ffmpeg jq'),
      source: Flag.string('Use flox for portable tools or ubuntu for system packages'),
    },
  }

  async run({ rawArgs, context }: CommandArgs): Promise<CommandResult> {
    if (!terminalGuest()) return CommandResult.fail('Run this command inside a managed Sky agent VM.')
    if (Object.keys(rawArgs).some((key) => key !== '_' && key !== 'source'))
      return CommandResult.fail(
        'Use exact package names and only the optional --source flag, for example sky software:install ffmpeg jq.',
      )
    const source = rawArgs.source
    if (source !== undefined && source !== 'ubuntu' && source !== 'flox')
      return CommandResult.fail('Choose --source flox for tools or --source ubuntu for system packages.')
    const packages = rawArgs._.slice(1)
    context.output.log('Checking packages · ' + packages.join(', '))
    const result = await installPackages({ packages, source })
    if (!result.success) return CommandResult.fail(result.message)
    for (const pkg of result.packages) context.output.log(pkg.name + ' ' + pkg.version)
    context.output.log(result.message)
    return CommandResult.success(result)
  }
}
