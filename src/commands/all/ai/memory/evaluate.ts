import {
  Command,
  CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { scenarios } from '#lib/memory/evaluation/cases.ts'
import { historyWindow, inspectHistory, type HistoryReport } from '#lib/memory/evaluation/history.ts'
import {
  compareAnswers,
  generator,
  modelRates,
  preview,
  type ModelReport,
  type Preview,
} from '#lib/memory/evaluation/model.ts'
import { replay, type ReplayReport } from '#lib/memory/evaluation/replay.ts'
import { historySummary, modelSummary, previewSummary, recordedSummary } from '#lib/memory/evaluation/report.ts'
import { chatLogDirOf } from '#shared/models/Chat/ChatStore/logFile.ts'

const params = {
  list: Flag.bool('List the offline cases', { default: false }),
  cases: Flag.string('Comma-separated case IDs from --list'),
  details: Flag.bool('Include learning decisions, deliveries and paired answers', { default: false }),
  json: Flag.bool('Print the full report as JSON', { default: false }),
  history: Flag.bool('Inspect local saved chats within an explicit date range', { default: false }),
  from: Flag.string('First notebook date for --history (YYYY-MM-DD)'),
  through: Flag.string('Last notebook date for --history (YYYY-MM-DD, up to 31 days inclusive)'),
  limit: Flag.number('Maximum chats to inspect with --history (1–100, default 25)'),
  profile: Flag.string('Preview a synthetic A/B comparison with this model profile'),
  inputRate: Flag.number('USD per million input tokens for this profile'),
  outputRate: Flag.number('USD per million output tokens for this profile'),
  execute: Flag.bool('Run the model comparison and blind reviews. Provider charges may apply.', { default: false }),
}
type Params = InferParams<typeof params>
type Result =
  | { mode: 'list'; cases: { id: string; title: string }[] }
  | HistoryReport
  | (ReplayReport & { preview?: Preview; modelReview?: ModelReport })

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'ai:memory:evaluate': { params: Params; result: Result }
  }
}

export default class MemoryEvaluateTask extends Command {
  static override description: CommandDescription = {
    name: 'ai:memory:evaluate',
    description: 'Compare memory behavior offline or inspect a bounded sample of saved chats',
    descriptionLong: [
      'By default, replay synthetic chats in disposable stores with recorded answers and feedback.',
      'Use --history for aggregate local counts. Personal chats never enter model comparisons.',
      'A model profile and token rates preview the cost. Add --execute to run synthetic answer pairs and blind reviews.',
    ],
    usage: [
      'sky ai:memory:evaluate',
      'sky ai:memory:evaluate --cases scope,pattern --details',
      'sky ai:memory:evaluate --history --from 2031-03-01 --through 2031-03-07 --limit 20',
      'sky ai:memory:evaluate --cases scope --profile <name> --inputRate <usd> --outputRate <usd>',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output } = context
    const print = (result: Result, text: string) => {
      output.log(args.json ? JSON.stringify(result, null, 2) : text)
      return CommandResult.success(result)
    }
    try {
      const model =
        args.profile !== undefined || args.execute || args.inputRate !== undefined || args.outputRate !== undefined
      if (args.history) {
        if (model || args.cases !== undefined || args.list || args.details)
          return CommandResult.fail(
            'Use --history with only --from, --through, --limit and --json. Model replay accepts synthetic cases only.',
          )
        const window = historyWindow(args.from, args.through, args.limit)
        const report = await inspectHistory(
          { timeDir: context.config.DIR_TIME, chatLogDir: chatLogDirOf(context.config.DIR_STATE_AI_CHATS) },
          window,
        )
        return print(report, historySummary(report))
      }
      if (args.from !== undefined || args.through !== undefined || args.limit !== undefined)
        return CommandResult.fail('Use --history to specify a date range or chat limit.')
      const ids =
        args.cases === undefined ? scenarios.map((item) => item.id) : args.cases.split(',').map((id) => id.trim())
      const selected = scenarios.filter((item) => ids.includes(item.id))
      if (!selected.length || selected.length !== ids.length)
        return CommandResult.fail('Choose unique case IDs from --list. Received ' + ids.join(', ') + '.')
      if (args.list) {
        if (model) return CommandResult.fail('Remove --list to preview a model comparison.')
        const cases = selected.map(({ id, title }) => ({ id, title }))
        return print({ mode: 'list', cases }, cases.map((item) => item.id + ' · ' + item.title).join('\n'))
      }
      if (model && !args.profile)
        return CommandResult.fail(
          'Choose a --profile and supply --inputRate and --outputRate to preview a model comparison.',
        )
      const report = await replay(selected)
      const summary = recordedSummary(report, args.details)
      if (
        !report.safetyPassed ||
        !report.noMoreUnsupported ||
        (selected.length === scenarios.length && !report.fewerCorrections)
      ) {
        print(report, summary)
        return CommandResult.fail(
          'The recorded comparison failed. Review the case failures and repeated correction rate with --details.',
        )
      }
      if (!args.profile) return print(report, summary)
      const rates = modelRates(args.inputRate, args.outputRate)
      const { getProfile } = await import('#shared/ai/models.ts')
      const profile = getProfile(args.profile)
      const plan = preview(report, profile, rates)
      const estimate = previewSummary(plan)
      if (!args.execute)
        return print({ ...report, preview: plan }, estimate + '\nPreview only. Add --execute to run these calls.')
      if (args.json) output.error(estimate)
      else output.log(estimate)
      const modelReview = await compareAnswers(report, rates, await generator(profile))
      return print({ ...report, preview: plan, modelReview }, modelSummary(modelReview, args.details))
    } catch (error) {
      return CommandResult.fail(error instanceof Error ? error.message : String(error))
    }
  }
}
