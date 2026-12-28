import { Command, CommandResult } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription } from '#commands/mod.ts'
import { createWorkstreamsRuntime } from '#lib/workstreams/runtime.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'

type Result = { items: WorkstreamRecord[]; errors: { path: string; message: string }[] }
declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'workstreams:list': { params: Record<string, never>; result: Result }
  }
}

export default class WorkstreamsList extends Command {
  static override description: CommandDescription = {
    name: 'workstreams:list',
    description: 'Read projects, current activities, decisions, and saved results.',
    usage: ['sky workstreams:list'],
  }

  async run({ context }: CommandArgs): Promise<CommandResult<Result>> {
    const { store } = createWorkstreamsRuntime(context.config)
    const report = await store.report()
    const result = { ...report, items: report.items.filter((item) => !item.assignment) }
    context.output.log(JSON.stringify(result, null, 2))
    return CommandResult.success(result)
  }
}
