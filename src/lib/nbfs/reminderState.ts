import * as path from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import ListDocument from '#shared/models/Markdown/ListDocument/mod.ts'
import { Instant, PlainDate, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import currentTimezoneIANA from '#universal/dates/timezones/currentTimezoneIANA.ts'
import { blockRaw } from './listBlocks.ts'
import { legacyFirstSeenEpochMs } from './reminderExpiry.ts'

export const REMINDERS_STATE_VERSION = 2
const MAX_ACTIVE_DAYS_KEPT = 14

/** Extensible per-reminder metadata stored in local state (outside the synced notebook). */
export interface ReminderMetadata {
  /** ISO instant when the reminder was added, first seen, or last kept/rescheduled. */
  createdAt: string
  /** Calendar date YYYY-MM-DD corresponding to createdAt. */
  firstSeen: string
}

export interface ReminderStateFile {
  version: number
  /** Normalized reminder block -> metadata. */
  items: Record<string, ReminderMetadata>
  /** YYYY-MM-DD -> ISO instant of first observed activity on that notebook day. */
  dayFirstActive: Record<string, string>
  /** Legacy v1 field kept optional for backward-compatible parsing only. */
  firstSeen?: Record<string, string>
}

/** Normalize a reminder block so bullet style and trailing spaces do not create false duplicates. */
export function normalizeReminderKey(block: string): string {
  const lines = block.replace(/\r\n/g, '\n').split('\n')
  lines[0] = blockRaw(lines[0])
  return lines
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
}

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  try {
    return new PlainDate(value).ymd === value
  } catch {
    return false
  }
}

export function parseInstantMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    return Instant.from(value).epochMilliseconds
  } catch {
    return null
  }
}

/** Every recurring reminder line defined in reminders.md, regardless of which day pattern owns it. */
export async function loadRecurringReminderKeys(remindersFile: string | undefined): Promise<Set<string>> {
  const keys = new Set<string>()
  if (!remindersFile || !(await exists(remindersFile))) return keys
  const markdown = await readTextFile(remindersFile)
  const doc = ListDocument.fromMarkdown(markdown)
  for (const list of doc.lists) {
    for (const item of list.items) {
      const normalized = blockRaw(item)
      if (normalized) keys.add(normalized)
    }
  }
  return keys
}

export function reminderStatePaths(stateRoot: string): { dir: string; file: string; lock: string } {
  const dir = path.join(stateRoot, 'reminders')
  return {
    dir,
    file: path.join(dir, 'ages.json'),
    lock: path.join(dir, 'ages.lock'),
  }
}

/** Parse v2 or legacy v1 ages.json into the normalized v2 shape. */
export function parseReminderState(
  raw: Partial<ReminderStateFile> | null | undefined,
  timezone = currentTimezoneIANA(),
): ReminderStateFile {
  const items: Record<string, ReminderMetadata> = {}
  const dayFirstActive: Record<string, string> = {}

  if (raw && typeof raw === 'object') {
    if (raw.items && typeof raw.items === 'object') {
      for (const [key, entry] of Object.entries(raw.items)) {
        if (!key || !entry || typeof entry !== 'object') continue
        const createdMs = parseInstantMs(entry.createdAt)
        const ymd = isValidYmd(entry.firstSeen) ? entry.firstSeen : null
        if (createdMs !== null) {
          const derivedYmd =
            ymd ?? Instant.fromEpochMilliseconds(createdMs).toZonedDateTimeISO(timezone).toPlainDate().toString()
          items[key] = { createdAt: Instant.fromEpochMilliseconds(createdMs).toString(), firstSeen: derivedYmd }
        } else if (ymd) {
          items[key] = {
            createdAt: Instant.fromEpochMilliseconds(legacyFirstSeenEpochMs(ymd, timezone)).toString(),
            firstSeen: ymd,
          }
        }
      }
    }

    // Legacy v1 compatibility: flat Record<key, YYYY-MM-DD> in firstSeen.
    if (raw.firstSeen && typeof raw.firstSeen === 'object') {
      for (const [key, ymd] of Object.entries(raw.firstSeen)) {
        if (!key || items[key] || !isValidYmd(ymd)) continue
        items[key] = {
          createdAt: Instant.fromEpochMilliseconds(legacyFirstSeenEpochMs(ymd, timezone)).toString(),
          firstSeen: ymd,
        }
      }
    }

    if (raw.dayFirstActive && typeof raw.dayFirstActive === 'object') {
      for (const [ymd, instant] of Object.entries(raw.dayFirstActive)) {
        const ms = parseInstantMs(instant)
        if (isValidYmd(ymd) && ms !== null) {
          dayFirstActive[ymd] = Instant.fromEpochMilliseconds(ms).toString()
        }
      }
    }
  }

  return { version: REMINDERS_STATE_VERSION, items, dayFirstActive }
}

/** Prune dayFirstActive entries older than MAX_ACTIVE_DAYS_KEPT from referenceDay. */
export function pruneDayFirstActive(
  dayFirstActive: Record<string, string>,
  referenceDay: PlainDate,
): Record<string, string> {
  const cutoff = referenceDay.addDays(-MAX_ACTIVE_DAYS_KEPT).ymd
  const next: Record<string, string> = {}
  for (const [ymd, instant] of Object.entries(dayFirstActive)) {
    if (ymd >= cutoff) next[ymd] = instant
  }
  return next
}

/** Read the current reminder state without acquiring the write lock. */
export async function readReminderState(
  stateRoot: string,
  timezone = currentTimezoneIANA(),
): Promise<ReminderStateFile> {
  const { file } = reminderStatePaths(stateRoot)
  return parseReminderState(await readJson<Partial<ReminderStateFile>>(file), timezone)
}

/** Run an atomic read-modify-write against ages.json under ages.lock. */
export async function updateReminderState<T>(
  stateRoot: string,
  timezone: string,
  mutate: (state: ReminderStateFile) => Promise<{ result: T; dirty: boolean }> | { result: T; dirty: boolean },
): Promise<T> {
  const { file, lock } = reminderStatePaths(stateRoot)
  return withProcessLock(lock, async () => {
    const state = parseReminderState(await readJson<Partial<ReminderStateFile>>(file), timezone)
    const { result, dirty } = await mutate(state)
    if (dirty) {
      await writeJson(
        file,
        {
          version: REMINDERS_STATE_VERSION,
          items: state.items,
          dayFirstActive: state.dayFirstActive,
        } satisfies ReminderStateFile,
        2,
      )
    }
    return result
  })
}

export function metadataForNow(now: ZonedDateTime): ReminderMetadata {
  const normalized = now.normalize()
  return {
    createdAt: Instant.fromEpochMilliseconds(now.epochMilliseconds).toString(),
    firstSeen: normalized.date,
  }
}

/**
 * Record creation timestamps for one or more reminder blocks.
 * When `reset` is true (explicit add, keep, or move onto today), overwrites any prior timestamp.
 * When `reset` is false (lazy seeding), only populates missing keys.
 */
export async function recordReminderCreated(
  stateRoot: string,
  blocks: string[],
  now: ZonedDateTime,
  options: { reset?: boolean } = {},
): Promise<void> {
  const keys = blocks.map(normalizeReminderKey).filter(Boolean)
  if (!keys.length) return
  const fresh = metadataForNow(now)
  await updateReminderState(stateRoot, now.timezone, (state) => {
    let dirty = false
    for (const key of keys) {
      if (options.reset || !state.items[key]) {
        state.items[key] = fresh
        dirty = true
      }
    }
    return { result: undefined, dirty }
  })
}

/** Preserve age metadata when a reminder's text is edited in place on the same day. */
export async function renameReminderMetadata(
  stateRoot: string,
  oldBlock: string,
  newBlock: string,
  now: ZonedDateTime,
): Promise<void> {
  const oldKey = normalizeReminderKey(oldBlock)
  const newKey = normalizeReminderKey(newBlock)
  if (!oldKey || !newKey || oldKey === newKey) return
  await updateReminderState(stateRoot, now.timezone, (state) => {
    const existing = state.items[oldKey]
    if (!existing) {
      if (!state.items[newKey]) {
        state.items[newKey] = metadataForNow(now)
        return { result: undefined, dirty: true }
      }
      return { result: undefined, dirty: false }
    }
    state.items[newKey] = existing
    delete state.items[oldKey]
    return { result: undefined, dirty: true }
  })
}

/** Delete metadata for one or more reminder keys (e.g. moved to a future day so it starts fresh later). */
export async function deleteReminderMetadata(
  stateRoot: string,
  blocks: string[],
  timezone = currentTimezoneIANA(),
): Promise<void> {
  const keys = blocks.map(normalizeReminderKey).filter(Boolean)
  if (!keys.length) return
  await updateReminderState(stateRoot, timezone, (state) => {
    let dirty = false
    for (const key of keys) {
      if (key in state.items) {
        delete state.items[key]
        dirty = true
      }
    }
    return { result: undefined, dirty }
  })
}

/** Reset a reminder's clock to `now` (Keep action) and return its previous metadata for Undo. */
export async function keepReminder(
  stateRoot: string,
  block: string,
  now: ZonedDateTime,
): Promise<{ previous: ReminderMetadata | null; current: ReminderMetadata }> {
  const key = normalizeReminderKey(block)
  const current = metadataForNow(now)
  return updateReminderState(stateRoot, now.timezone, (state) => {
    const previous = key && state.items[key] ? { ...state.items[key] } : null
    if (key) state.items[key] = current
    return { result: { previous, current }, dirty: Boolean(key) }
  })
}

/** Restore a reminder's prior metadata (Undo of Keep). */
export async function restoreReminderMetadata(
  stateRoot: string,
  block: string,
  previous: ReminderMetadata | null,
  timezone = currentTimezoneIANA(),
): Promise<void> {
  const key = normalizeReminderKey(block)
  if (!key) return
  await updateReminderState(stateRoot, timezone, (state) => {
    if (previous) state.items[key] = previous
    else delete state.items[key]
    return { result: undefined, dirty: true }
  })
}

/**
 * Record the earliest observed active moment on `dayYmd`, clamping to >= `dayStartedMs` when known.
 * Returns the recorded first-active epoch ms for `dayYmd`.
 */
export async function recordDayActive(
  stateRoot: string,
  dayYmd: string,
  activeMs: number,
  timezone: string,
  dayStartedMs?: number | null,
): Promise<number> {
  const clamped = dayStartedMs != null ? Math.max(activeMs, dayStartedMs) : activeMs
  return updateReminderState(stateRoot, timezone, (state) => {
    const existingMs = parseInstantMs(state.dayFirstActive[dayYmd])
    const effectiveExisting =
      existingMs != null && (dayStartedMs == null || existingMs >= dayStartedMs) ? existingMs : null
    if (effectiveExisting !== null && effectiveExisting <= clamped) {
      return { result: effectiveExisting, dirty: false }
    }
    state.dayFirstActive[dayYmd] = Instant.fromEpochMilliseconds(clamped).toString()
    state.dayFirstActive = pruneDayFirstActive(state.dayFirstActive, new PlainDate(dayYmd))
    return { result: clamped, dirty: true }
  })
}
