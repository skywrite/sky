import * as path from 'node:path'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import {
  type DatedFilter,
  type EntitySpec,
  type MappedDay,
  type TagFilter,
  type TextFilter,
  docBase,
  getDateForDocument,
  matchesDatedFilter,
  matchesTagFilter,
  matchesTextFilter,
  perRow,
} from './shared.ts'

export type DailySummaryFilter = DatedFilter & TagFilter & TextFilter

// A weekly summary has the same filename. A file inside actions/ can also be called summary.md.
// Classify the directory independently of whether the neighboring day.md is visible.
function isDailySummary(file: string): boolean {
  return (
    path.basename(file) === 'summary.md' &&
    parseTimePath(file)?.kind === 'day' &&
    parseTimePath(path.dirname(file))?.kind !== 'day'
  )
}

export default {
  type: '*',
  selects: (_, file) => isDailySummary(file),
  sortByDate: true,
  matches: (doc, filter, file) =>
    matchesDatedFilter(doc, filter, file) && matchesTagFilter(doc, filter) && matchesTextFilter(doc, filter),
  mapper: (ctx) =>
    perRow((doc, file) => ({
      date: getDateForDocument(doc, file) ?? '',
      day: ctx.dayFor(doc, file),
      ...docBase(doc, file),
    })),
} satisfies EntitySpec<DailySummaryFilter, ReturnType<typeof docBase> & { date: string; day: MappedDay | null }>
