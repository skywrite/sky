import { Arg, Command, CommandResult, type CommandArgs, type CommandDescription } from '#commands/mod.ts'
import { requestBroker } from '#lib/agents/broker/client.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'

export default class BrokerRequest extends Command {
  static override description: CommandDescription = {
    name: 'broker:request',
    description: 'Request an authorized folder, messaging, purchasing or browser action from this agent’s Mac',
    params: { request: Arg.string('One quoted JSON object, such as \'{"op":"accounts"}\'') },
  }
  async run({ rawArgs, context }: CommandArgs): Promise<CommandResult> {
    if (!terminalGuest()) return CommandResult.fail('Run this command in a managed agent VM.')
    let body: unknown
    try {
      body = JSON.parse(String(rawArgs._[1]))
    } catch {
      return CommandResult.fail('Use one quoted JSON object.')
    }
    const result = await requestBroker(body)
    context.output.log(JSON.stringify(result))
    return result.ok ? CommandResult.success(result) : CommandResult.fail(result.message)
  }
}
