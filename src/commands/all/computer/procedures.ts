import { Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { computerRoot } from '#lib/computerUse/journal.ts'
import { Procedures } from '#lib/computerUse/procedures.ts'
import { features } from '#lib/computerUse/request.ts'

const params = {
  disable: Flag.string('Disable one named procedure version and invalidate its preview', { optional: true }),
  version: Flag.number('Version to disable', { optional: true }),
}
export default class ComputerProceduresCommand extends Command {
  static override description: CommandDescription = {
    name: 'computer:procedures',
    description: 'List reviewed local procedures or disable a version.',
    params,
  }

  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    if (!features().procedures)
      return CommandResult.fail(
        'Local procedure replay is off. Enable experimental.computerUse.procedures to review saved procedures.',
      )
    const procedures = new Procedures(computerRoot)
    if (args.disable !== undefined || args.version !== undefined) {
      if (!args.disable || !args.version)
        return CommandResult.fail('Supply --disable NAME and --version NUMBER together.')
      try {
        await procedures.disable(args.disable, args.version)
      } catch {
        return CommandResult.fail(
          'Could not disable this version. Check its exact name and version with sky computer:procedures.',
        )
      }
      context.output.log('Disabled ' + args.disable + ' v' + args.version + '.')
      return CommandResult.success()
    }
    const records = await procedures.list()
    if (!records.length)
      context.output.log('No reviewed procedures yet. Use --save-as NAME with a background task or an export.')
    for (const item of records) {
      const timing = item.lastMs === undefined ? '' : ' · last run ' + item.lastMs + ' ms'
      context.output.log(
        item.name +
          ' v' +
          item.version +
          ' · ' +
          (item.ready ? 'preview required' : 'paused') +
          ' · ' +
          item.successes +
          ' verified · ' +
          item.pauses +
          ' paused' +
          timing,
      )
    }
    return CommandResult.success(records)
  }
}
