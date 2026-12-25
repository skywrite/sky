import { Command, CommandResult } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription } from '#commands/mod.ts'
import { readWaitingAutomation } from '#lib/waitingOn/automation.ts'
import type { CheckResult } from '#lib/waitingOn/check.ts'
import { runWaitingCheck } from '#lib/waitingOn/run.ts'

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'waiting:check': { params: Record<string, never>; result: CheckResult }
  }
}

const things = (count: number) => (count === 1 ? '1 thing' : `${count} things`)

function describe({ outcome, added, closed }: CheckResult): string {
  if (outcome === 'busy') return 'Another check is under way.'
  if (outcome === 'nothing') return 'Nothing new to read.'
  return [
    added && `Added ${things(added)}.`,
    closed && `Checked off ${things(closed)}.`,
    !added && !closed && 'Read what was new. The list stays as it was.',
    outcome === 'more' && 'There is more to read next time.',
  ]
    .filter(Boolean)
    .join(' ')
}

export default class WaitingCheck extends Command {
  static override description: CommandDescription = {
    name: 'waiting:check',
    description: 'Read new messages, sent mail and meeting notes, and bring the Waiting On list up to date.',
    usage: ['sky waiting:check'],
  }

  async run({ context }: CommandArgs): Promise<CommandResult<CheckResult>> {
    const { config, secrets, systemNow, automation, signal } = context
    const charter = await readWaitingAutomation(config, automation?.name)
    const result = await runWaitingCheck(config, {
      secrets,
      now: () => systemNow,
      rules: charter?.rules,
      // Automations run one after another, so a long read doesn't hold up the ones behind it.
      batches: automation ? 1 : undefined,
      signal,
    })
    const message = describe(result)
    context.output.log(message)
    return CommandResult.success(result, message)
  }
}
