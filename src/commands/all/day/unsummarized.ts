import colors from 'picocolors'
import { Command, CommandResult } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription } from '#commands/mod.ts'
import { notebookDays } from '#shared/nbfs/dayFiles.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { configured, layoutByPattern } from '#shared/nbfs/layout/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

type Result = { days: string[]; currentDay: string }

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'day:unsummarized': { params: Record<string, never>; result: Result }
  }
}

export default class DayUnsummarizedTask extends Command {
  static override description: CommandDescription = {
    name: 'day:unsummarized',
    description: 'List previous notebook days without a saved summary',
    descriptionLong: [
      'Lists days with a day.md file but no summary.md, oldest first.',
      'Excludes the current notebook day and future days. Uses the calendar date when no day has been started.',
      'Does not generate summaries or change files.',
    ],
  }

  async run({ context }: CommandArgs): Promise<CommandResult<Result>> {
    const { config, output } = context
    let currentDay: PlainDate
    try {
      currentDay = context.notebookNow.plainDateTime.plainDate
    } catch {
      currentDay = context.systemNow.plainDateTime.plainDate
    }
    const layout = layoutByPattern(config.NBFS_LAYOUT) ?? configured
    const missing = new Set<string>()
    for await (const { file, date } of notebookDays(config.DIR_TIME, layout)) {
      if (PlainDate.compare(date, currentDay) < 0 && !(await hasDaySummary(file))) missing.add(date.ymd)
    }
    const days = [...missing].sort()
    output.log(
      days.length ? colors.yellow('\n  Days without summaries:') : colors.green('\n  ✓ No days without summaries'),
    )
    output.log(colors.gray(`  Excluding current notebook day: ${currentDay.ymd}\n`))
    for (const ymd of days)
      output.log(`    ${colors.yellowBright(ymd)} ${colors.gray('—')} ${new PlainDate(ymd).dayShort}`)
    if (days.length)
      output.log(colors.gray(`\n  ${days.length} ${days.length === 1 ? 'day' : 'days'} awaiting summary`))
    return CommandResult.success({ days, currentDay: currentDay.ymd })
  }
}
