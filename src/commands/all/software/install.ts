import { Arg, Command, CommandResult, type CommandArgs, type CommandDescription } from '#commands/mod.ts'
import { installPackages, terminalGuest } from '#lib/agents/terminal/mod.ts'

export default class SoftwareInstall extends Command {
  static override description: CommandDescription = {
    name: 'software:install',
    description: 'Install Ubuntu packages in this managed Sky agent VM',
    params: { package: Arg.string('One or more exact Ubuntu package names, such as ffmpeg jq') },
  }

  async run({ rawArgs, context }: CommandArgs): Promise<CommandResult> {
    if (!terminalGuest()) return CommandResult.fail('Run this command inside a managed Sky agent VM.')
    if (Object.keys(rawArgs).some((key) => key !== '_'))
      return CommandResult.fail(
        'Use exact Ubuntu package names without options, for example sky software:install ffmpeg jq.',
      )
    const packages = rawArgs._.slice(1)
    context.output.log('Checking Ubuntu packages · ' + packages.join(', '))
    const result = await installPackages({ packages })
    if (!result.success) return CommandResult.fail(result.message)
    for (const pkg of result.packages) context.output.log(pkg.name + ' ' + pkg.version)
    context.output.log(result.message)
    return CommandResult.success(result)
  }
}
