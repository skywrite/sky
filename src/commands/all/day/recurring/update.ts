import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { Command, CommandResult, dayArg } from '#commands/mod.ts'
import { ensureDay, withDayWrite } from '#lib/nbfs/mod.ts'
import { expandTaskNotes, newTaskItem } from '#lib/nbfs/taskNotes.ts'
import readTextFile from '#shared/fs/readTextFile.ts'
import DayDocument from '#shared/models/Day/mod.ts'
import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import { readDay, writeDay } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import extractDayItems from '../_extractDayItems.ts'

const params = { day: dayArg() }
type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'day:recurring:update': { params: Params; result: undefined }
  }
}

function occurrenceKey(item: string) {
  const [title, ...notes] = item.split(/\r?\n/)
  return [DayDocument.isItemDone(title) ? title.replaceAll('~~', '') : title, notes.join('\n').trim()].join('\n')
}

// An earlier startup attempt may have saved these tasks. Two matching templates
// still need two occurrences, so each saved copy can satisfy only one match.
function missingOccurrences(items: string[], saved: string[]) {
  const available = new Map<string, number>()
  for (const item of saved) {
    const key = occurrenceKey(item)
    available.set(key, (available.get(key) ?? 0) + 1)
  }
  return items.filter((item) => {
    const key = occurrenceKey(item)
    const copies = available.get(key)
    if (!copies) return true
    available.set(key, copies - 1)
    return false
  })
}

export default class DayRecurringUpdateTask extends Command {
  static override description: CommandDescription = {
    name: 'day:recurring:update',
    description: 'Extract recurring tasks into day.',
    params,
  }

  async run({ context, args }: CommandArgs<Params>): Promise<CommandResult> {
    const { config } = context
    const plainDate = args.day ?? PlainDate.today()

    const sources = [
      ['Professional', config.FILE_RECURRING_PROFESSIONAL],
      ['Personal', config.FILE_RECURRING_PERSONAL],
    ]
    const templates = await Promise.all(
      sources.map(async ([category, file]) => {
        const source = await readTextFile(file)
        const items = extractDayItems(ListDocument.fromMarkdown(source), plainDate)
        return { category, file, source, items }
      }),
    )

    return withDayWrite(config, plainDate.ymd, async () => {
      await ensureDay(plainDate, config.DIR_TIME)
      const original = await readDay(plainDate, config.DIR_TIME)
      let day = original
      for (const { category, file, source, items } of templates) {
        if (!items.length) continue
        // Compare notes relative to the template before allocating any new references.
        const expanded = await expandTaskNotes(config, file, original.toMarkdown())
        const { lists } = ListDocument.fromMarkdown(expanded)
        for (const [kind, matches] of [
          ['Commitments', DayDocument.itemStartsWithTime],
          ['Todos', DayDocument.itemDoesNotStartWithTime],
        ] as const) {
          const title = `${category} ${kind}`
          const saved = lists.find((list) => list.title === title)?.items ?? []
          for (const item of missingOccurrences(items.filter(matches), saved)) {
            day = day.addItem(title, await newTaskItem(config, file, source, item))
          }
        }
      }
      if (day !== original) await writeDay(day, config.DIR_TIME)
      return CommandResult.success()
    })
  }
}
