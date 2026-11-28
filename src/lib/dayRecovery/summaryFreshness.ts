import { readdir, stat } from 'node:fs/promises'
import * as path from 'node:path'

export interface SummaryFreshness {
  hasSummary: boolean
  /** True when a day source file changed after `summary.md` was written (past the grace window). */
  stale: boolean
  summaryMtimeMs: number | null
  latestSourceMtimeMs: number | null
}

const DEFAULT_GRACE_MS = 2_000
const MAX_WALK_DEPTH = 4

async function latestMtimeInDir(dir: string, summaryPath: string, depth: number): Promise<number | null> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let latest: number | null = null
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (full === summaryPath) continue
    if (entry.isDirectory()) {
      if (depth >= MAX_WALK_DEPTH) continue
      const nested = await latestMtimeInDir(full, summaryPath, depth + 1)
      if (nested !== null && (latest === null || nested > latest)) latest = nested
    } else if (entry.isFile()) {
      try {
        const info = await stat(full)
        if (latest === null || info.mtimeMs > latest) latest = info.mtimeMs
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
  return latest
}

/**
 * Compare `summary.md` against all files inside `dayDirPath` (`day.md`, `actions/meetings`,
 * `actions/recaps`, `actions/notes`, `actions/journals`, etc.) to detect post-summary changes.
 */
export async function checkSummaryFreshness(dayDirPath: string, graceMs = DEFAULT_GRACE_MS): Promise<SummaryFreshness> {
  const summaryPath = path.join(dayDirPath, 'summary.md')
  let summaryMtimeMs: number
  try {
    summaryMtimeMs = (await stat(summaryPath)).mtimeMs
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hasSummary: false, stale: false, summaryMtimeMs: null, latestSourceMtimeMs: null }
    }
    throw error
  }
  const latestSourceMtimeMs = await latestMtimeInDir(dayDirPath, summaryPath, 0)
  const stale = latestSourceMtimeMs !== null && latestSourceMtimeMs > summaryMtimeMs + graceMs
  return { hasSummary: true, stale, summaryMtimeMs, latestSourceMtimeMs }
}
