import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { FinishedUpdate } from '../../../../lib/upgrade/updateLog.ts'
import { monthDay } from '../../messages/dayLabels.ts'
import { plural } from '../settingsBlocks.tsx'

export interface UpdateDay {
  ymd: string
  updates: Array<FinishedUpdate & { time: string }>
}

/** Updates by the day they finished on, where the reader is. The list and its days stay newest first. */
export function updateDays(updates: FinishedUpdate[], timeZone?: string): UpdateDay[] {
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const days: UpdateDay[] = []
  for (const update of updates) {
    const at = Object.fromEntries(clock.formatToParts(update.at).map(({ type, value }) => [type, value]))
    const ymd = `${at.year}-${at.month}-${at.day}`
    if (days.at(-1)?.ymd !== ymd) days.push({ ymd, updates: [] })
    days.at(-1)!.updates.push({ ...update, time: `${Number(at.hour)}:${at.minute}` })
  }
  return days
}

/** "Today", "Yesterday", a weekday within the past week, then the date. */
export function dayName(ymd: string, today: string = PlainDate.today().ymd): string {
  const now = new PlainDate(today)
  if (ymd === today) return 'Today'
  if (ymd === now.addDays(-1).ymd) return 'Yesterday'
  if (ymd < today && ymd > now.addDays(-7).ymd) return new PlainDate(ymd).dayLong
  return ymd.slice(0, 4) === today.slice(0, 4) ? monthDay(ymd) : `${monthDay(ymd)} ${ymd.slice(0, 4)}`
}

/** Whether an update still waits for its description. One that only checked the notebook changed no files. */
export const undescribed = ({ files, news, undone }: FinishedUpdate) => files > 0 && !news?.length && !undone

/** A long migration names its first changes and counts the rest. */
const CHANGES_SHOWN = 4

/** What a migration did, from the exact changes the updater applied to the notebook. */
export function migrationLines(migration: Exclude<FinishedUpdate['migration'], 'off' | null>): {
  lines: string[]
  rest: string[]
} {
  const lines = [
    ...new Set(
      migration.changes.map(({ kind, from, to }) =>
        kind === 'move' ? `“${from}” moved to “${to}”` : `“${from}” is now “${to}”`,
      ),
    ),
  ]
  const more = lines.length - CHANGES_SHOWN
  return {
    lines: lines.slice(0, CHANGES_SHOWN),
    rest: [
      ...(more > 0 ? [`${more} more`] : []),
      ...(migration.notes ? [plural(migration.notes, 'note')] : []),
      ...(migration.inspector === 'pi'
        ? [migration.notes || lines.length ? 'Pi inspected the code' : 'Pi inspected the code. No changes needed.']
        : []),
    ],
  }
}
