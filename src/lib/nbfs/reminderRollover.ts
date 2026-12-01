import * as path from 'node:path'
import { readOptional } from '#lib/outbox/files.ts'
import type { WorkstreamStorageConfig } from '#lib/workstreams/storagePaths.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { Instant, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { appendTaskBlock } from './fileTaskItems.ts'
import { blockRaw, planSection, removeBlock } from './listBlocks.ts'
import { moveItemMarkdown } from './moveItemMarkdown.ts'
import { writePlanningChanges } from './planningChanges.ts'
import { legacyFirstSeenEpochMs } from './reminderExpiry.ts'
import {
  loadRecurringReminderKeys,
  metadataForNow,
  normalizeReminderKey,
  parseInstantMs,
  pruneDayFirstActive,
  updateReminderState,
  type ReminderMetadata,
} from './reminderState.ts'
import withDayWrite from './withDayWrite.ts'

export { loadRecurringReminderKeys, normalizeReminderKey } from './reminderState.ts'

const REMINDERS_LIST = 'Reminders'
const DEFAULT_LOOKBACK_DAYS = 14

export interface ReminderRolloverConfig extends WorkstreamStorageConfig {
  DIR_TIME: string
  DIR_STATE: string
  FILE_REMINDERS?: string
}

export interface ReminderRolloverOptions {
  config: ReminderRolloverConfig
  targetDay: PlainDate
  autoRollover: boolean
  expireDays: number
  lookbackDays?: number
  now?: ZonedDateTime
}

export interface ReminderRolloverResult {
  moved: number
  expired: number
  deduped: number
  daysCleared: string[]
}

function daysBetween(from: PlainDate, to: PlainDate): number {
  const hours = new PlainDateTime({ date: from.ymd, time: '00:00' })
    .until(new PlainDateTime({ date: to.ymd, time: '00:00' }))
    .total('hours')
  return Math.round(hours / 24)
}

function earlierMetadata(
  recorded: ReminderMetadata | undefined,
  fallbackYmd: string,
  timezone: string,
): ReminderMetadata {
  const fallbackMs = legacyFirstSeenEpochMs(fallbackYmd, timezone)
  const fallback: ReminderMetadata = {
    createdAt: Instant.fromEpochMilliseconds(fallbackMs).toString(),
    firstSeen: fallbackYmd,
  }
  if (!recorded) return fallback
  const recordedMs = parseInstantMs(recorded.createdAt)
  if (recordedMs === null) return fallback
  // Keep recorded creation timestamp if it belongs to the source day or an earlier day.
  return recorded.firstSeen <= fallbackYmd ? recorded : fallback
}

/**
 * Roll unfinished reminders from recent unclosed past days onto targetDay,
 * deduplicating copies and preserving creation timestamps in state/reminders/ages.json.
 *
 * Recurring reminders from reminders.md expire after 1 day when expiry is enabled.
 * Ad-hoc reminders are NOT expunged here — they roll onto targetDay so the owner always
 * gets a fair daytime window before the hourly `day:reminders:expunge` automation drops them.
 */
export async function rolloverReminders(options: ReminderRolloverOptions): Promise<ReminderRolloverResult> {
  const empty: ReminderRolloverResult = { moved: 0, expired: 0, deduped: 0, daysCleared: [] }
  if (!options.autoRollover) return empty

  const { config, targetDay, expireDays } = options
  const now = options.now ?? new ZonedDateTime()
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS
  const targetFile = path.join(config.DIR_TIME, dayFile(targetDay))

  // Never modify a day that is already closed with a summary.
  if (await hasDaySummary(targetFile)) return empty

  const recurringKeys = await loadRecurringReminderKeys(config.FILE_REMINDERS)

  return updateReminderState(config.DIR_STATE, now.timezone, async (state) => {
    const items = state.items
    let moved = 0
    let expired = 0
    let deduped = 0
    const daysCleared: string[] = []

    // Walk chronologically (oldest -> newest) so the earliest creation timestamp wins naturally.
    for (let offset = lookbackDays; offset >= 1; offset--) {
      const from = targetDay.addDays(-offset)
      const sourceFile = path.join(config.DIR_TIME, dayFile(from))
      if (await hasDaySummary(sourceFile)) continue

      await withDayWrite(config, from.ymd, async () => {
        const source = await readOptional(sourceFile)
        if (source === undefined) return
        const section = planSection(source, REMINDERS_LIST)
        const rows = section?.rows.filter((row) => row.raw && DayDocument.isItemNotDone(row.raw)) ?? []
        if (!rows.length) return

        await withDayWrite(config, targetDay.ymd, async () => {
          const targetBefore = await readOptional(targetFile)
          let targetAfter = targetBefore ?? DayDocument.createFutureDay(targetDay).toMarkdown()
          const targetSeen = new Set<string>()
          for (const row of planSection(targetAfter, REMINDERS_LIST)?.rows ?? []) {
            if (row.raw && DayDocument.isItemNotDone(row.raw)) {
              const key = normalizeReminderKey(row.block)
              targetSeen.add(key)
              if (!items[key]) items[key] = metadataForNow(now)
            }
          }

          let sourceAfter = source
          let targetMutated = false

          for (const row of rows) {
            const movedBlock = moveItemMarkdown(row.block, source, sourceFile, targetFile)
            const key = normalizeReminderKey(movedBlock)
            const titleKey = blockRaw(movedBlock)

            const meta = earlierMetadata(items[key], from.ymd, now.timezone)
            const ageDays = daysBetween(new PlainDate(meta.firstSeen), targetDay)
            const isRecurring = recurringKeys.has(titleKey)
            // Recurring reminders clear after 1 day on rollover; ad-hoc reminders are expunged during active daytime hours.
            const isExpired = expireDays > 0 && isRecurring && ageDays >= 1

            if (isExpired) {
              expired++
            } else if (targetSeen.has(key)) {
              deduped++
              // Keep the earlier creation timestamp when an identical item was already on targetDay.
              items[key] = meta
            } else {
              targetSeen.add(key)
              items[key] = meta
              targetAfter = appendTaskBlock(targetAfter, targetDay, REMINDERS_LIST, movedBlock, false)
              targetMutated = true
              moved++
            }

            // Consumed in source order, so occurrence 0 always targets this exact copy.
            sourceAfter = removeBlock(sourceAfter, REMINDERS_LIST, row.raw, 0)
          }

          const changes: Array<{ file: string; before: string | undefined; after: string }> = []
          if (targetMutated && targetAfter !== targetBefore) {
            changes.push({ file: targetFile, before: targetBefore, after: targetAfter })
          }
          changes.push({ file: sourceFile, before: source, after: sourceAfter })
          await writePlanningChanges(changes)
          daysCleared.push(from.ymd)
        })
      })
    }

    // Prune metadata entries to reminders currently alive on targetDay so completed/expired
    // items start fresh if re-added later.
    const nextItems: Record<string, ReminderMetadata> = {}
    const targetCurrent = await readOptional(targetFile)
    if (targetCurrent !== undefined) {
      for (const row of planSection(targetCurrent, REMINDERS_LIST)?.rows ?? []) {
        if (!row.raw || !DayDocument.isItemNotDone(row.raw)) continue
        const key = normalizeReminderKey(row.block)
        nextItems[key] = items[key] ?? metadataForNow(now)
      }
    }
    state.items = nextItems
    state.dayFirstActive = pruneDayFirstActive(state.dayFirstActive, targetDay)

    return { result: { moved, expired, deduped, daysCleared }, dirty: true }
  })
}
