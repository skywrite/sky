/**
 * Dedicated saved-chat view and direct frontmatter metadata updates.
 *
 * Opening a saved chat from Today, Search, People, Links, or Backlinks lands on
 * `/<day>/chats/<subpath>` in the real Chat UI — without turning the chat into
 * an active live thread until the person actually sends a follow-up message.
 * Editing tags or links in the Details rail writes straight to the file's YAML
 * frontmatter while leaving the transcript body untouched.
 */

import * as path from 'node:path'
import type { ReplySource } from '#lib/needsResponse/replyChat.ts'
import { chatHref } from '#lib/notebook/chatPage.ts'
import type { TokenUsage } from '#shared/ai/usage.ts'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import { readChatLog } from '#shared/models/Chat/ChatStore/logFile.ts'
import { listDayChats, loadResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import type { ContextDocRecord, ContextTurnLog, TurnStats } from '#shared/models/Chat/document/ContextLog/mod.ts'
import { branchDir, replyThreadsDir } from '#shared/models/Chat/document/lineage.ts'
import ChatDocument, { type ChatSummary } from '#shared/models/Chat/document/mod.ts'
import { chatStatistics } from '#shared/models/Chat/document/statistics.ts'
import { adjustmentInModelTokens, countsInModelTokens, statsInModelTokens } from '#shared/models/Chat/modelTokens.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { relWithReasons } from '#shared/models/Markdown/Document/relationships.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import splitYamlMarkdown from '#shared/models/Markdown/util/splitYamlMarkdown.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { timingLine } from '#shared/timing/summary.ts'
import { parseWithError, stringify } from '#shared/yaml/mod.ts'
import type { ContextAdjustment } from '#universal/ai/contextAdjustment.ts'
import type { Effort } from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import { readMarkdownContent, saveMarkdownContent } from '../markdown-preview/content.ts'
import { toNotebookRelativePath } from '../markdown-preview/request.ts'
import { type BranchPoint, branchPoints } from './branchPoint.ts'
import { type EnrichedContextDoc, type EnrichedTimelineEntry, enrichContextPayload } from './contextMeta.ts'
import { type ChatFileItem, chatFilesOf } from './enrichment.ts'
import type { ChatSettingsHost, SavedBranch } from './mod.ts'
import type { ReplyThreadSummary } from './replyThreads.ts'
import { restoredReplySource } from './responseSource.ts'
import { timelineOf } from './timeline.ts'

const CHAT_PATH_RE = /^time\/(\d{4})\/(?:[^/]+\/){1,2}(\d{2})-(\d{2})\/actions\/ai-chats\/(.+)\.md$/

export { chatHref }

/** Resolve a saved-chat route `(day, slug)` back to a validated notebook-relative `.md` path. */
export function chatPathOf(day: string, slug: string, timeDir: string, baseDir: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const trimmed = slug.replace(/^\/+|\/+$/g, '')
  if (!trimmed) return null
  const segments = trimmed.split('/')
  if (segments.some((part) => !part || part === '.' || part === '..' || part === '_api' || part.startsWith('.'))) {
    return null
  }
  const file = path.join(timeDir, dayDir(day), 'actions', 'ai-chats', ...segments) + '.md'
  return toNotebookRelativePath(baseDir, file)
}

export interface SavedChatContextView {
  turn: number
  documents: number
  stats: TurnStats | null
  kept: EnrichedContextDoc[]
  cut: EnrichedContextDoc[]
  log: EnrichedTimelineEntry[]
}

export interface SavedChatView {
  path: string
  day: string
  title: string
  created: string | null
  summarySection: ChatSummary | null
  replySource?: ReplySource
  turns: ConversationMessage[]
  inherited: number
  parent: {
    chat: string
    turn: number
    title: string | null
    href: string | null
    kind?: 'thread'
  } | null
  branchPoints: Array<BranchPoint | null>
  branches: SavedBranch[]
  replyThreads: ReplyThreadSummary[]
  usage: Array<TokenUsage & { at: number; model: string; modelLabel?: string; effort?: Effort }>
  timings: Array<{ at: number; text: string }>
  adjustments: Array<{ at: number; adjustment: ContextAdjustment }>
  tags: string[]
  rel: string[]
  files: ChatFileItem[]
  context: SavedChatContextView | null
  documents: number | null
  kept: number | null
  version: number
}

/** Derive the last recorded context snapshot and full turn timeline from a saved chat's log. */
export function savedContextOf(
  log: ContextTurnLog[],
  turns: ConversationMessage[],
  ratio = 1,
  meta?: { baseDir: string; markdownStore?: MarkdownStore | null },
): SavedChatContextView | null {
  if (log.length === 0) return null
  const timeline = timelineOf(log, turns, ratio)
  const docs = new Map<string, ContextDocRecord>()
  let lastStats: TurnStats | null = null
  let lastTurn = 0
  for (const entry of log) {
    lastTurn = Math.max(lastTurn, entry.turn)
    if (entry.stats) lastStats = statsInModelTokens(entry.stats, ratio)
    const snapshot = entry.universe ?? entry.pruned
    if (snapshot) {
      docs.clear()
      for (const rec of countsInModelTokens(snapshot, ratio)) docs.set(rec.path, rec)
    }
    for (const rec of countsInModelTokens([...(entry.diff ?? []), ...(entry.added ?? [])], ratio)) {
      if (!docs.has(rec.path)) docs.set(rec.path, rec)
    }
  }
  const all = [...docs.values()]
  const kept = all.filter((doc) => !doc.cut)
  const cut = all.filter((doc) => Boolean(doc.cut))
  return enrichContextPayload(
    {
      turn: lastTurn,
      documents: all.length,
      stats: lastStats,
      kept,
      cut,
      log: timeline,
    },
    { baseDir: meta?.baseDir ?? '', markdownStore: meta?.markdownStore },
  )
}

function fileTitle(file: string): string {
  return (file.split('/').at(-1) ?? file)
    .replace(/\.md$/i, '')
    .replace(/^\d{1,3}-\d{2}_/, '')
    .replace(/[-_]/g, ' ')
}

export async function readSavedChatView(input: {
  relPath: string
  baseDir: string
  chatLogDir?: string
  settings?: ChatSettingsHost
  markdownStore?: MarkdownStore | null
}): Promise<SavedChatView | null> {
  const absPath = path.resolve(input.baseDir, input.relPath)
  const rel = toNotebookRelativePath(input.baseDir, absPath)
  if (!rel || !CHAT_PATH_RE.test(rel)) return null
  if (!(await exists(absPath))) return null

  const [snapshot, resume] = await Promise.all([
    readMarkdownContent(absPath),
    loadResumeSession(absPath, { baseDir: input.baseDir, chatLogDir: input.chatLogDir }),
  ])
  const turns = resume.state.conversation
  const log = resume.state.contextLog
  const lastModel = log.findLast((entry) => entry.settings)?.settings?.model
  const profileName = lastModel ? (input.settings?.profileFor?.(lastModel, '') ?? lastModel) : ''
  const ratio = profileName ? (input.settings?.tokenRatio?.(profileName) ?? 1) : 1

  const usage: SavedChatView['usage'] = []
  const timings: SavedChatView['timings'] = []
  const adjustments: SavedChatView['adjustments'] = []
  for (const entry of log) {
    const at = entry.turn * 2 - 1
    if (entry.usage) {
      const model = entry.settings?.preset ?? entry.settings?.model ?? ''
      const modelLabel = entry.settings?.model ? prettyModel(entry.settings.model) : undefined
      usage.push({
        at,
        ...entry.usage,
        model,
        ...(modelLabel ? { modelLabel } : {}),
        ...(entry.settings?.effort ? { effort: entry.settings.effort } : {}),
      })
    }
    if (entry.timing) timings.push({ at, text: timingLine(entry.timing) })
    if (entry.adjustment) {
      adjustments.push({ at, adjustment: adjustmentInModelTokens(entry.adjustment, ratio) })
    }
  }

  let parentTitle: string | null = null
  if (resume.parent) {
    const parentAbs = path.join(input.baseDir, resume.parent.chat)
    try {
      parentTitle = ChatDocument.fromMarkdown(await readTextFile(parentAbs)).summary || fileTitle(resume.parent.chat)
    } catch {
      parentTitle = fileTitle(resume.parent.chat)
    }
  }

  const branchRows = await listDayChats(branchDir(absPath)).catch(() => [])
  const branches: SavedBranch[] = branchRows
    .filter((row) => row.parent?.chat === rel && row.parent.kind !== 'thread')
    .map((row) => ({
      chat: path.relative(input.baseDir, row.path),
      turn: row.parent!.turn,
      title: row.summary || null,
      time: row.time,
    }))
    .sort((a, b) => a.turn - b.turn || a.time.localeCompare(b.time))

  const replyRows = await listDayChats(replyThreadsDir(absPath)).catch(() => [])
  const replyThreads: ReplyThreadSummary[] = []
  for (const row of replyRows) {
    if (row.parent?.kind !== 'thread' || row.parent.chat !== rel) continue
    const doc = ChatDocument.fromMarkdown(await readTextFile(row.path))
    const childLog = await readChatLog(
      row.path,
      doc.markdown,
      input.chatLogDir ? { baseDir: input.baseDir, chatLogDir: input.chatLogDir } : undefined,
    )
    replyThreads.push({
      id: null,
      chat: path.relative(input.baseDir, row.path),
      turn: row.parent.turn,
      key: row.parent.key,
      title: row.summary || null,
      replies: row.exchanges,
      state: 'done',
      busy: false,
      preview: doc.conversation.findLast((message) => message.role === 'assistant')?.content ?? '',
      statistics: chatStatistics(childLog.entries, doc.conversation.length),
    })
  }
  replyThreads.sort((a, b) => a.turn - b.turn)

  const parsedTime = parseTimePath(rel)
  const day = (parsedTime?.kind === 'day' ? parsedTime.date.ymd : resume.created) ?? ''
  const context = savedContextOf(log, turns, ratio, {
    baseDir: input.baseDir,
    markdownStore: input.markdownStore,
  })
  const files = chatFilesOf({
    turns,
    attachments: resume.attachments,
    baseDir: input.baseDir,
    day,
    savedPath: rel,
  })

  return {
    path: rel,
    day,
    title: resume.summary || fileTitle(rel),
    created: resume.created,
    summarySection: resume.summarySection ?? null,
    replySource: restoredReplySource(resume),
    turns,
    inherited: resume.inherited,
    parent: resume.parent
      ? {
          chat: resume.parent.chat,
          turn: resume.parent.turn,
          title: parentTitle,
          href: chatHref(resume.parent.chat),
          ...(resume.parent.kind ? { kind: resume.parent.kind } : {}),
        }
      : null,
    branchPoints: branchPoints(turns),
    branches,
    replyThreads,
    usage,
    timings,
    adjustments,
    tags: [...resume.tags],
    rel: [...resume.rel],
    files,
    context,
    documents: context ? context.documents : null,
    kept: context?.stats?.kept ?? (context ? context.kept.length : null),
    version: snapshot.version,
  }
}

function cleanList(raw: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const trimmed = item.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/**
 * Update `tags` and/or `rel` in a saved chat file's YAML frontmatter directly
 * without rewriting its conversation body or turning it into a live thread.
 */
export async function updateSavedChatMetadata(input: {
  relPath: string
  baseDir: string
  tags?: string[]
  rel?: string[]
  expectedVersion?: number
  markdownStore?: MarkdownStore | null
}): Promise<{ tags: string[]; rel: string[]; version: number }> {
  const absPath = path.resolve(input.baseDir, input.relPath)
  const rel = toNotebookRelativePath(input.baseDir, absPath)
  if (!rel || !CHAT_PATH_RE.test(rel)) throw new Error('Path is not a saved chat in the notebook.')

  const current = await readMarkdownContent(absPath)
  const { yaml: yamlText, markdown } = splitYamlMarkdown(current.content)
  const parsed = yamlText ? parseWithError(yamlText) : { data: {}, error: undefined }
  if (parsed.error) throw new Error(`Frontmatter is malformed: ${parsed.error}`)
  const doc = ChatDocument.fromMarkdown(current.content)
  const yaml: Record<string, unknown> = structuredClone((parsed.data as Record<string, unknown>) ?? {})

  const nextTags = input.tags !== undefined ? cleanList(input.tags) : [...doc.tags]
  const nextRel = input.rel !== undefined ? cleanList(input.rel) : [...doc.rel]

  if (input.tags !== undefined) {
    yaml['tags'] = nextTags.length > 0 ? nextTags.join('; ') : null
  }
  if (input.rel !== undefined) {
    yaml['rel'] = nextRel.length > 0 ? (relWithReasons(nextRel, doc.relationships) ?? null) : null
  }

  const keyOrder = ChatDocument.yamlKeyOrder
  const serialized = stringify(yaml, keyOrder.length > 0 ? { keyOrder } : undefined)
  const nextContent = `---\n${serialized}\n---${markdown.startsWith('\n') ? markdown : `\n${markdown}`}`

  const saved = await saveMarkdownContent(absPath, nextContent, input.expectedVersion)
  input.markdownStore?.set(absPath, saved.content)
  return { tags: nextTags, rel: nextRel, version: saved.version }
}
