import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { exists } from '#shared/fs/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { checkSummaryFreshness } from './summaryFreshness.ts'

export interface RecoveryAttempt {
  lastAttemptMs: number
  failed?: boolean
}

export interface AutoRefreshOptions {
  timeDir: string
  today: PlainDate
  nowMs: number
  enabled: boolean
  /** How many past days back to check for stale summaries (default: 7). */
  lookbackDays?: number
  /** Wait after the newest file edit before refreshing so active edits/imports finish (default: 2 min). */
  settleMs?: number
  /** Cooldown before retrying a failed day refresh (default: 30 min). */
  errorCooldownMs?: number
  /** Refresh callback — runs `summary:day --force` for `ymd`. */
  refresh: (ymd: string) => Promise<void>
  isBusy?: (ymd: string) => boolean
  state: Map<string, RecoveryAttempt>
}

export interface AutoRefreshResult {
  checked: number
  refreshed: string[]
  errors: Array<{ day: string; message: string }>
}

export interface AutoCloseOptions {
  timeDir: string
  today: PlainDate
  nowMs: number
  enabled: boolean
  /** Minimum age in calendar days before an untouched open day auto-closes (default: 2). */
  afterDays: number
  /** Furthest back to look for open days to auto-close (default: 14). */
  lookbackDays?: number
  /** Skip days whose `day.md` changed within this window so active work is never closed mid-edit (default: 2 hours). */
  settleMs?: number
  /** Cooldown before retrying a failed auto-close (default: 60 min). */
  errorCooldownMs?: number
  /** Close callback — backfills missing recaps and generates `summary.md` (without force). */
  close: (ymd: string) => Promise<void>
  isBusy?: (ymd: string) => boolean
  state: Map<string, RecoveryAttempt>
}

export interface AutoCloseResult {
  eligible: number
  closed: string[]
  errors: Array<{ day: string; message: string }>
}

const DEFAULT_REFRESH_LOOKBACK_DAYS = 7
const DEFAULT_REFRESH_SETTLE_MS = 2 * 60_000
const DEFAULT_REFRESH_ERROR_COOLDOWN_MS = 30 * 60_000

const DEFAULT_CLOSE_LOOKBACK_DAYS = 14
const DEFAULT_CLOSE_SETTLE_MS = 2 * 3_600_000
const DEFAULT_CLOSE_ERROR_COOLDOWN_MS = 60 * 60_000

/**
 * Find past notebook days (strictly before `today`) that have a `day.md` and no `summary.md`,
 * sorted oldest first, bounded to the last `maxDaysBack` calendar days.
 */
export async function findOpenPastDays(options: {
  timeDir: string
  today: PlainDate
  maxDaysBack?: number
}): Promise<string[]> {
  const maxDaysBack = options.maxDaysBack ?? DEFAULT_CLOSE_LOOKBACK_DAYS
  const open: string[] = []
  for (let offset = maxDaysBack; offset >= 1; offset--) {
    const candidate = options.today.addDays(-offset)
    const file = path.join(options.timeDir, dayFile(candidate))
    if (!(await exists(file))) continue
    if (await hasDaySummary(file)) continue
    open.push(candidate.ymd)
  }
  return open
}

/**
 * Quietly refresh at most one stale summarized past day per pass when `enabled` is true.
 * Performs zero filesystem work when `enabled` is false.
 */
export async function runAutoRefreshPass(options: AutoRefreshOptions): Promise<AutoRefreshResult> {
  if (!options.enabled) return { checked: 0, refreshed: [], errors: [] }
  const lookbackDays = options.lookbackDays ?? DEFAULT_REFRESH_LOOKBACK_DAYS
  const settleMs = options.settleMs ?? DEFAULT_REFRESH_SETTLE_MS
  const errorCooldownMs = options.errorCooldownMs ?? DEFAULT_REFRESH_ERROR_COOLDOWN_MS

  let checked = 0
  const refreshed: string[] = []
  const errors: Array<{ day: string; message: string }> = []

  for (let offset = 1; offset <= lookbackDays; offset++) {
    const candidate = options.today.addDays(-offset)
    const ymd = candidate.ymd
    if (options.isBusy?.(ymd)) continue
    const prior = options.state.get(ymd)
    if (prior?.failed && options.nowMs - prior.lastAttemptMs < errorCooldownMs) continue

    const dirPath = path.join(options.timeDir, dayDir(candidate))
    const freshness = await checkSummaryFreshness(dirPath)
    if (!freshness.hasSummary) continue
    checked++
    if (!freshness.stale || freshness.latestSourceMtimeMs === null) continue
    if (options.nowMs - freshness.latestSourceMtimeMs < settleMs) continue

    options.state.set(ymd, { lastAttemptMs: options.nowMs, failed: false })
    try {
      await options.refresh(ymd)
      refreshed.push(ymd)
    } catch (error) {
      options.state.set(ymd, { lastAttemptMs: options.nowMs, failed: true })
      errors.push({ day: ymd, message: error instanceof Error ? error.message : String(error) })
    }
    // Cap at 1 summary refresh per heartbeat pass so background work stays unobtrusive.
    break
  }

  return { checked, refreshed, errors }
}

/**
 * Automatically close at most one untouched open past day (older than `afterDays`) per pass
 * when `enabled` is true. Performs zero filesystem work when `enabled` is false.
 */
export async function runAutoClosePass(options: AutoCloseOptions): Promise<AutoCloseResult> {
  if (!options.enabled) return { eligible: 0, closed: [], errors: [] }
  const afterDays = Math.max(1, Math.floor(options.afterDays))
  const lookbackDays = Math.max(afterDays, options.lookbackDays ?? DEFAULT_CLOSE_LOOKBACK_DAYS)
  const settleMs = options.settleMs ?? DEFAULT_CLOSE_SETTLE_MS
  const errorCooldownMs = options.errorCooldownMs ?? DEFAULT_CLOSE_ERROR_COOLDOWN_MS

  let eligible = 0
  const closed: string[] = []
  const errors: Array<{ day: string; message: string }> = []

  // Oldest eligible day first.
  for (let offset = lookbackDays; offset >= afterDays; offset--) {
    const candidate = options.today.addDays(-offset)
    const ymd = candidate.ymd
    const file = path.join(options.timeDir, dayFile(candidate))
    if (!(await exists(file))) continue
    if (await hasDaySummary(file)) continue
    eligible++

    if (options.isBusy?.(ymd)) continue
    const prior = options.state.get(ymd)
    if (prior?.failed && options.nowMs - prior.lastAttemptMs < errorCooldownMs) continue

    try {
      const info = await stat(file)
      if (options.nowMs - info.mtimeMs < settleMs) continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }

    options.state.set(ymd, { lastAttemptMs: options.nowMs, failed: false })
    try {
      await options.close(ymd)
      closed.push(ymd)
    } catch (error) {
      options.state.set(ymd, { lastAttemptMs: options.nowMs, failed: true })
      errors.push({ day: ymd, message: error instanceof Error ? error.message : String(error) })
    }
    // Cap at 1 auto-close per heartbeat pass.
    break
  }

  return { eligible, closed, errors }
}
