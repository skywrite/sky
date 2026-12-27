import { Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { runAutomationAiTask, type AiTaskResult } from '#lib/automations/aiTask.ts'
import { createAutomationDeliveryLedger } from '#lib/automations/deliveryLedger.ts'
import {
  DEFAULT_AI_TASK_TOOLS,
  DEFAULT_MAX_COST_USD,
  DEFAULT_MAX_DURATION_SEC,
  DEFAULT_MAX_STEPS,
  createNotebookSourceReader,
} from '#lib/automations/sources.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'

const params = {
  sources: Flag.stringArray('Permitted relative notebook sources for ongoing runs', { required: true }),
  exclude: Flag.stringArray('Explicitly excluded paths or folders (always override sources)', { optional: true }),
  tools: Flag.stringArray('Permitted private tools (read-sources, write-private-draft)', {
    default: () => [...DEFAULT_AI_TASK_TOOLS],
  }),
  destination: Flag.string('Private output directory inside the notebook', { optional: true }),
  maxDurationSec: Flag.number('Maximum duration in seconds', { default: DEFAULT_MAX_DURATION_SEC }),
  maxCostUsd: Flag.number('Maximum estimated model cost in USD', { default: DEFAULT_MAX_COST_USD }),
  maxSteps: Flag.number('Maximum reasoning steps per run', { default: DEFAULT_MAX_STEPS }),
  instructions: Flag.string('Override task instructions (defaults to the charter brief)', { optional: true }),
}

type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'automations:ai-task': {
      params: Params
      result: AiTaskResult
    }
  }
}

export default class AutomationsAiTaskCommand extends Command {
  static override description: CommandDescription = {
    name: 'automations:ai-task',
    description: 'Run a bounded scheduled AI task over permitted sources to filter ideas and draft privately.',
    descriptionLong: [
      'Reads only explicitly permitted sources (honoring exclusions and never touching setup-only context),',
      'checks previously delivered results to avoid repeats, stays quiet when nothing stands out,',
      'and writes private drafts inside the notebook without publishing externally.',
    ],
    usage: [
      'sky automations:ai-task --sources notes/newsletters --exclude journal --destination notes/automation-drafts/ideas',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<AiTaskResult>> {
    const automationName = context.automation?.name ?? 'ai-task'
    const now = context.automation?.now ?? context.systemNow.normalize().plainDateTime
    const storage = workstreamStoragePaths(context.config)

    let brief = args.instructions?.trim() ?? ''
    if (!brief && context.automation?.name) {
      const { byName } = await loadAutomationDir(context.config.DIR_AUTOMATIONS, [storage.automationsDir])
      brief = byName.get(context.automation.name)?.automation.brief ?? ''
    }

    const result = await runAutomationAiTask({
      automationName,
      brief,
      args: {
        sources: args.sources,
        ...(args.exclude ? { exclude: args.exclude } : {}),
        tools: args.tools,
        ...(args.destination ? { destination: args.destination } : {}),
        maxDurationSec: args.maxDurationSec,
        maxCostUsd: args.maxCostUsd,
        maxSteps: args.maxSteps,
        ...(args.instructions ? { instructions: args.instructions } : {}),
      },
      mode: 'live',
      notebookRoot: context.config.DIR_BASE,
      now,
      target: context.automation?.target,
      sourceReader: createNotebookSourceReader(context.config.DIR_BASE),
      deliveryLedger: createAutomationDeliveryLedger(storage.stateDir),
      signal: context.signal,
    })

    context.output.log(result.message)
    if (result.outcome === 'failed') {
      return CommandResult.fail(result.message, result)
    }
    return CommandResult.success(result, result.message)
  }
}
