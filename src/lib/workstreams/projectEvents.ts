import * as path from 'node:path'
import { insertBlock, planSection } from '#lib/nbfs/listBlocks.ts'
import type { PlanningChange } from '#lib/nbfs/planningChanges.ts'
import { readOptional, withLock } from '#lib/outbox/files.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { dayFile, notebookTimeAt } from '#shared/nbfs/mod.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { workstreamFile } from './files.ts'
import type { WorkstreamStore } from './store.ts'
import { type Workstream, WorkstreamError } from './types.ts'

export type ProjectEvent = {
  when: PlainDateTime
  kind: 'Created' | 'completed' | 'canceled' | 'paused' | 'reopened' | 'resumed'
  detail?: string
}
const LIST = 'Professional Complete'

/** Workstream history is in UTC. Replay on the day open at that instant, including extended hours. */
export async function previousProjectEvents(work: Workstream, timeDir: string): Promise<ProjectEvent[]> {
  const local = (at: string) => notebookTimeAt(new PlainDateTime(at).toString(), { systemTimezone: 'UTC', timeDir })
  const events: ProjectEvent[] = [{ when: await local(work.created), kind: 'Created', detail: work.title }]
  for (const entry of work.history) {
    if (entry.activityId) continue
    const changed =
      entry.kind === 'updated' && /^Set project to (completed|canceled|paused|active)\.$/.exec(entry.summary)
    const kind = changed ? (changed[1] === 'active' ? 'reopened' : changed[1]) : entry.kind
    if (kind !== 'completed' && kind !== 'canceled' && kind !== 'paused' && kind !== 'reopened' && kind !== 'resumed')
      continue
    const prefix = `Project ${kind}.`
    const detail = entry.summary.startsWith(prefix) ? entry.summary.slice(prefix.length).trim() : undefined
    events.push({ when: await local(entry.at), kind, detail })
  }
  return events
}

export function addProjectEvent(content: string, ref: string, event: ProjectEvent) {
  const { when, kind } = event
  const detail = event.detail?.replace(/\s+/g, ' ').trim()
  const prefix = `${when.time} > projects/${ref} -> `
  const rows = planSection(content, LIST)?.rows ?? []
  // An explicit retry can encounter the first copy of the day entry after an interrupted write.
  const last = rows.findLast((row) => row.raw.startsWith(prefix))
  if (last?.raw.slice(prefix.length).split('|', 1)[0].trim().toLowerCase() === kind.toLowerCase()) return content
  const index = rows.findIndex(({ raw }) => /^\d\d:\d\d >/.test(raw) && raw.slice(0, 5) > when.time)
  return insertBlock(content, LIST, `- ${prefix}${kind}${detail ? ' | ' + detail : ''}`, index)
}

/** Take the same day locks as Today, in a stable order, through the overview and record commit. */
export async function withProjectDays<T>(
  store: WorkstreamStore,
  timeDir: string,
  ref: string,
  events: ProjectEvent[],
  save: (days: PlanningChange[]) => Promise<T>,
): Promise<T> {
  const days = [...new Set(events.map((event) => event.when.plainDate.ymd))].sort()
  const changes: PlanningChange[] = []
  const visit = async (i: number): Promise<T> => {
    if (i === days.length) return save(changes)
    const day = days[i]
    return withLock(path.join(store.stateDir, `day-${day}.lock`), async () => {
      const entries = events.filter((event) => event.when.plainDate.ymd === day)
      const date = entries[0].when.plainDate
      const file = await workstreamFile(store.notebookRoot, path.join(timeDir, dayFile(date)))
      try {
        const before = await readOptional(file)
        let after = before ?? DayDocument.createFutureDay(date).toMarkdown()
        for (const event of entries) after = addProjectEvent(after, ref, event)
        changes.push({ file, before, after })
      } catch (error) {
        throw new WorkstreamError(
          `Could not record the project on ${day}. Check the day file and try again. ${error instanceof Error ? error.message : ''}`,
          409,
        )
      }
      return visit(i + 1)
    })
  }
  return visit(0)
}
