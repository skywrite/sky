import { realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { readTextFile, walk } from '#shared/fs/mod.ts'
import { chatLogPath, readChatLog } from '#shared/models/Chat/ChatStore/logFile.ts'
import ChatDocument from '#shared/models/Chat/document/mod.ts'
import { markdownLines } from '#shared/models/Chat/document/shape.ts'
import { packedMemoryTurns, visibleTurnText } from '#shared/models/Chat/enrich.ts'
import { memoryRevision } from '#shared/models/Memory/mod.ts'
import { memoryDeliveries } from '#shared/models/Memory/usage.ts'
import { dayAIChatsDir } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

export interface Window {
  from: string
  through: string
  limit: number
}

export function historyWindow(from?: string, through?: string, limit = 25): Window {
  if (!from || !through || !z.iso.date().safeParse(from).success || !z.iso.date().safeParse(through).success)
    throw new Error('Choose --from and --through as YYYY-MM-DD for local inspection.')
  if (through < from || through > PlainDate.from(from).addDays(30).ymd)
    throw new Error('Choose a chronological window of at most 31 days, inclusive.')
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error('Choose a whole --limit between 1 and 100 chats.')
  return { from, through, limit }
}

async function within(root: string, file: string, bytes: number) {
  try {
    const relative = path.relative(await realpath(root), await realpath(file))
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false
    const info = await stat(file)
    return info.isFile() && info.size <= bytes
  } catch {
    return false
  }
}

/** A conservative coverage proxy. Matching an English directive twice does not establish a preference. */
function directives(text: string) {
  const found: string[] = []
  for (const line of markdownLines(text)) {
    if (!line.structural) continue
    const trimmed = line.text.trim()
    if (trimmed.length < 12 || trimmed.length > 240) continue
    if (
      /^(?:please |always |never |don't |do not |i prefer |from now on |next time |instead |remember )/i.test(trimmed)
    )
      found.push(trimmed)
  }
  return found
}

function thresholds(counts: Map<string, number>) {
  const support = [...counts.values()]
  return [1, 2, 3].map((chats) => ({
    chats,
    distinctPhrases: support.filter((n) => n >= chats).length,
    subsequentRepeats: support.reduce((total, n) => total + Math.max(0, n - chats), 0),
  }))
}

/** Only aggregate numbers escape the scan. No current note can leak backwards into historical evidence. */
export async function inspectHistory(dirs: { timeDir: string; chatLogDir: string }, window: Window) {
  const { from, through, limit } = historyWindow(window.from, window.through, window.limit)
  const { timeDir, chatLogDir } = dirs
  const home = { baseDir: path.dirname(timeDir), chatLogDir }
  const full = new Map<string, number>()
  const packed = new Map<string, number>()
  const result = {
    visited: 0,
    skipped: 0,
    chats: 0,
    withLogs: 0,
    withoutLogs: 0,
    userTurns: 0,
    undated: 0,
    clipped: 0,
    initial: 0,
    addition: 0,
    documentTokens: 0,
    applied: 0,
    skippedOps: 0,
  }
  let limited = false
  days: for (let day = PlainDate.from(from); day.ymd <= through; day = day.addDays(1)) {
    const dir = path.join(timeDir, dayAIChatsDir(day))
    for await (const entry of walk(dir, { includeDirs: false, exts: ['.md'], maxDepth: 12 })) {
      if (result.visited === limit) {
        limited = true
        break days
      }
      result.visited++
      try {
        if (!(await within(timeDir, entry.path, 2 * 1024 * 1024))) {
          result.skipped++
          continue
        }
        const raw = await readTextFile(entry.path)
        const doc = ChatDocument.fromMarkdown(raw)
        const turns = doc.conversation
        if (doc.yamlError || doc.yaml.temporary || !turns.length) {
          result.skipped++
          continue
        }
        const log = chatLogPath(entry.path, home)
        const hasSidecar = log && (await within(chatLogDir, log, 16 * 1024 * 1024))
        const { entries } = await readChatLog(entry.path, raw, hasSidecar ? home : undefined)
        const deliveries = memoryDeliveries(entries)
        const outcomes = entries.flatMap((turn) => turn.memory ?? [])
        const packedTurns = packedMemoryTurns(turns)
        const seen = new Set<string>()
        const visible = new Set<string>()
        let userTurns = 0
        let undated = 0
        let clipped = 0
        for (const [index, turn] of turns.entries()) {
          if (turn.role !== 'user') continue
          if (!turn.when) {
            userTurns++
            undated++
            continue
          }
          if (turn.when.slice(0, 10) < from || turn.when.slice(0, 10) > through) continue
          userTurns++
          const transcript = packedTurns[index]
          const text = visibleTurnText(turn)
          if (!transcript.includes('User: ' + text)) clipped++
          for (const phrase of directives(text)) {
            const key = memoryRevision(phrase.toLowerCase().replace(/\s+/g, ' '))
            seen.add(key)
            if (transcript.includes(phrase)) visible.add(key)
          }
        }
        for (const key of seen) full.set(key, (full.get(key) ?? 0) + 1)
        for (const key of visible) packed.set(key, (packed.get(key) ?? 0) + 1)
        result.chats++
        if (entries.length) result.withLogs++
        else result.withoutLogs++
        result.userTurns += userTurns
        result.undated += undated
        result.clipped += clipped
        for (const delivery of deliveries) {
          result[delivery.channel]++
          result.documentTokens += delivery.tokens
        }
        for (const op of outcomes) {
          if (op.outcome === 'applied') result.applied++
          else result.skippedOps++
        }
      } catch {
        result.skipped++
      }
    }
  }
  return {
    mode: 'history' as const,
    from,
    through,
    limit,
    limited,
    ...result,
    packed: thresholds(packed),
    full: thresholds(full),
    modelCalls: 0,
    modelCostUsd: 0,
  }
}

export type HistoryReport = Awaited<ReturnType<typeof inspectHistory>>
