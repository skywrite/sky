/**
 * Cross-session usage telemetry for the memory store — mined from the
 * context log every saved chat already keeps, with zero new
 * instrumentation. A log's doc records name every document the context
 * pipeline shipped or cut per turn; counting the ai/memory/ paths that
 * SHIPPED (no `cut` reason) tells the consolidator which memories actually
 * reach conversations. Quiet turns (`reused`) list no docs, so counts
 * understate — evidence of shipping is what expiry decisions need, not an
 * exact tally.
 */

import * as path from 'node:path'
import { readTextFile, walk } from '#shared/fs/mod.ts'
import { readChatLog } from '#shared/models/Chat/ChatStore/logFile.ts'
import type { ContextTurnLog } from '#shared/models/Chat/document/ContextLog/mod.ts'
import { dayAIChatsDir } from '#shared/nbfs/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'

/** Log paths are notebook-relative — no leading slash, unlike MEMORY_PATH_SEGMENT. */
const LOG_PATH_SEGMENT = 'ai/memory/'

export interface MemoryUsage {
  /** Turn-records in which the memory shipped into context */
  ships: number
  /** Day (YYYY-MM-DD) of the most recent chat that shipped it */
  lastShipped?: string
}

export interface MemoryUsageReport {
  /** Per-slug usage over the window */
  usage: Map<string, MemoryUsage>
  /** Chats whose logs were read — 0 means no telemetry, not "nothing used" */
  chatsScanned: number
}

/**
 * Scan the last `days` days of saved chats for memory-doc ships. A day with
 * no chats folder contributes nothing; an unreadable chat is skipped — the
 * telemetry is advisory and must never fail a consolidation run.
 */
export async function gatherMemoryUsage(opts: {
  timeDir: string
  /** Where saved chats keep their logs, under Sky's state */
  chatLogDir: string
  today: PlainDate
  days: number
}): Promise<MemoryUsageReport> {
  const usage = new Map<string, MemoryUsage>()
  const home = { baseDir: path.dirname(opts.timeDir), chatLogDir: opts.chatLogDir }
  let chatsScanned = 0

  for (let back = 0; back < opts.days; back++) {
    const day = opts.today.addDays(-back)
    const dir = path.join(opts.timeDir, dayAIChatsDir(day))
    for await (const entry of walk(dir, { includeDirs: false, exts: ['.md'] })) {
      try {
        const { entries } = await readChatLog(entry.path, await readTextFile(entry.path), home)
        if (entries.length === 0) continue
        chatsScanned++
        for (const { slug } of memoryDeliveries(entries)) {
          const prev = usage.get(slug)
          // Days scan newest-first, so the first ship seen is the latest.
          usage.set(slug, { ships: (prev?.ships ?? 0) + 1, lastShipped: prev?.lastShipped ?? day.ymd })
        }
      } catch {
        // Advisory telemetry: one unreadable chat never fails the run.
      }
    }
  }

  return { usage, chatsScanned }
}

export interface MemoryDelivery {
  slug: string
  turn: number
  channel: 'initial' | 'addition'
  tokens: number
}

/**
 * One exposure per document and turn in a single chat. Older logs only have diff.
 * An addition can also be a previously cut document that never shows up in diff.
 */
export function memoryDeliveries(entries: readonly ContextTurnLog[]): MemoryDelivery[] {
  const deliveries = new Map<string, MemoryDelivery>()
  for (const { turn, universe, diff, added } of entries) {
    for (const records of [universe, diff, added]) {
      for (const doc of records ?? []) {
        if (doc.cut || !doc.path.startsWith(LOG_PATH_SEGMENT) || !doc.path.endsWith('.md')) continue
        const slug = path.basename(doc.path, '.md')
        deliveries.set(JSON.stringify([turn, slug]), {
          slug,
          turn,
          tokens: doc.tokens,
          channel: turn === 1 ? 'initial' : 'addition',
        })
      }
    }
  }
  return [...deliveries.values()]
}
