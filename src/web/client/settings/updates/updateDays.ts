import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { FinishedUpdate, UpdateSummary } from '../../../../lib/upgrade/updateLog.ts'
import { monthDay } from '../../messages/dayLabels.ts'

export interface UpdateDay {
  ymd: string
  updates: Array<FinishedUpdate & { time: string }>
}

export interface MigrationChange {
  kind: 'move' | 'key' | 'heading' | 'edit'
  from: string
  to: string
}

export interface MigrationDetails {
  changes: MigrationChange[]
  more: number
  notes: number
  inspector?: 'pi' | 'codex' | 'claude'
}

/** Updates by the day they finished on, where the reader is. The list and its days stay newest first. */
export function updateDays(updates: FinishedUpdate[], timeZone?: string): UpdateDay[] {
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const days: UpdateDay[] = []
  for (const update of updates) {
    const at = Object.fromEntries(clock.formatToParts(update.at).map(({ type, value }) => [type, value]))
    const ymd = `${at.year}-${at.month}-${at.day}`
    if (days.at(-1)?.ymd !== ymd) days.push({ ymd, updates: [] })
    days.at(-1)!.updates.push({ ...update, time: `${at.hour}:${at.minute}` })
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

/** Short calendar date beside relative day names ("Today" → "Jan 16"); null when dayName already shows the date. */
export function daySubtitle(ymd: string, today: string = PlainDate.today().ymd): string | null {
  const now = new PlainDate(today)
  if (ymd === today || ymd === now.addDays(-1).ymd || (ymd < today && ymd > now.addDays(-7).ymd)) return monthDay(ymd)
  return null
}

/** Whether an update has a populated structured summary. */
export const hasSummary = (summary?: UpdateSummary | null): summary is UpdateSummary =>
  !!summary && (summary.abilities.length > 0 || !!summary.improved)

/** Whether an update has no visible description at all (neither a structured summary nor legacy headlines). */
export const undescribed = ({ files, summary, news, undone }: FinishedUpdate) =>
  files > 0 && !hasSummary(summary) && !news?.length && !undone

/** Whether the background describer still has work to do for this update, including migrating legacy entries. */
export const awaitingSummary = ({ files, summary, undone }: FinishedUpdate) =>
  files > 0 && !hasSummary(summary) && !undone

/** A long migration names its first changes and counts the rest. */
const CHANGES_SHOWN = 4

/** Deduplicated notebook changes from a migration, capped for display. */
export function migrationDetails(migration: Exclude<FinishedUpdate['migration'], 'off' | null>): MigrationDetails {
  const seen = new Set<string>()
  const unique: MigrationChange[] = []
  for (const change of migration.changes) {
    const key = `${change.kind}\0${change.from}\0${change.to}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(change)
  }
  return {
    changes: unique.slice(0, CHANGES_SHOWN),
    more: Math.max(0, unique.length - CHANGES_SHOWN),
    notes: migration.notes,
    ...(migration.inspector && { inspector: migration.inspector }),
  }
}
