import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { features } from '#lib/computerUse/request.ts'
import { runComputerTask } from '#lib/computerUse/runner.ts'

const params = {
  objective: Arg.string('One task for a locally selected Mac window'),
  action: Flag.string('task for delegated work, or inspect, preview, export, locate, select or next', {
    optional: true,
  }),
  visual: Flag.bool('Request local text recognition in the selected window for a task.', { default: false }),
  mode: Flag.string('Desktop access for a task. Use inspect (default), background or foreground.', { optional: true }),
  inputs: Flag.string('JSON array of ordered text inputs for the reviewed task.', { optional: true }),
  goals: Flag.string('JSON array of required final states with label and optional role, parent, value or selected.', {
    optional: true,
  }),
  app: Flag.string('Application name hint, for example TextEdit', { optional: true }),
  field: Flag.string('Exact accessible field label or visible word', { optional: true }),
  documentId: Flag.string('Expected report identifier', { optional: true }),
  revision: Flag.string('Expected revision', { optional: true }),
  output: Flag.string('New PDF filename on the Desktop', { optional: true }),
  saveAs: Flag.string('Offer to save the verified steps under this name', { optional: true }),
  procedure: Flag.string('Reviewed procedure to preview or replay', { optional: true }),
  version: Flag.number('Reviewed procedure version', { optional: true }),
}
export default class ComputerTaskCommand extends Command {
  static override description: CommandDescription = {
    name: 'computer:task',
    description: 'Delegate a desktop objective to Sky or inspect a selected Mac window. Requires local approval.',
    params,
  }
  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    let goals: unknown
    let inputs: unknown
    try {
      inputs = args.inputs === undefined ? undefined : JSON.parse(args.inputs)
      goals = args.goals === undefined ? undefined : JSON.parse(args.goals)
    } catch {
      return CommandResult.fail('Use JSON arrays for --goals and --inputs.')
    }
    const delegated =
      args.inputs !== undefined ||
      args.visual ||
      args.mode !== undefined ||
      args.goals !== undefined ||
      (features().operator && !args.field && !args.documentId && !args.revision)
    const action = args.action ?? (delegated ? 'task' : 'inspect')
    const result = await runComputerTask(
      { ...args, action, goals, inputs },
      {
        signal: context.signal,
        callId: crypto.randomUUID(),
        progress: ({ kind, round }) => context.output.log('Desktop · ' + kind + (round ? ' · step ' + round : '')),
      },
    )
    if (!result.success) return CommandResult.fail(result.report, result)
    context.output.log(result.report)
    return CommandResult.success(result)
  }
}
