/**
 * Background progressive tag and relationship enrichment for live web chats,
 * plus the shared file-item derivation used by both live and saved chat rails.
 */

import * as path from 'node:path'
import { autoRelMessage, mergeRel } from '#lib/notebook/enrich/autoRel.ts'
import { autoTagMessage } from '#lib/notebook/enrich/autoTag.ts'
import { mergeDocumentRel, resolveDocumentRel } from '#lib/notebook/enrich/documentRel.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import type { ModelChoice } from '#shared/ai/models.ts'
import { type ChatPartySources, readParties } from '#shared/models/Chat/ChatStore/save.ts'
import type { ContextTurnLog } from '#shared/models/Chat/document/ContextLog/mod.ts'
import { userSpeakerLabel } from '#shared/models/Chat/document/mod.ts'
import { universeOf } from '#shared/models/Chat/document/resume.ts'
import { buildChatTranscript, buildPersonTranscript, CHAT_ENRICH } from '#shared/models/Chat/enrich.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import { splitChatFiles } from '#universal/ai/chatFiles.ts'
import { explorerHref } from '../explorer/mod.ts'

export interface ChatFileItem {
  name: string
  /** Browser URL to open or download the file */
  href: string
  kind: 'clipped' | 'attachment' | 'created' | 'external'
  /** Notebook-relative path when the file lives inside the notebook */
  path?: string
}

export interface ChatMetadataView {
  tags: string[]
  rel: string[]
  files: ChatFileItem[]
  saved: string | null
  saves: boolean
  enriching: boolean
  enrichedTurn: number
  turns: number
}

export interface LiveChatEnrichInput extends ChatPartySources {
  turns: ConversationMessage[]
  summary: string
  contextLog: ContextTurnLog[]
  baseDir: string
  today: string
  existingRel: string[]
  excludePath?: string
}

export interface LiveChatEnrichResult {
  tags?: string[]
  rel?: string[]
}

export type LiveChatEnricher = (input: LiveChatEnrichInput) => Promise<LiveChatEnrichResult>

const LIVE_ENRICH_MODEL: ModelChoice = { task: 'chat-enrichment' }

/**
 * Default live progressive enricher for active web chats. Uses the configurable
 * `chat-enrichment` task (Balanced role by default) so suggestions land in the
 * background without blocking replies; Save & close runs the reasoning final pass.
 */
export const defaultLiveChatEnricher: LiveChatEnricher = async (input) => {
  const model = LIVE_ENRICH_MODEL
  const transcript = buildChatTranscript(input.turns)
  const subject = { from: userSpeakerLabel(), summary: input.summary, body: transcript }
  const relSubject = { ...subject, body: buildPersonTranscript(input.turns), existingRel: input.existingRel }
  try {
    const contextNames = await readParties(input.contextLog, input.baseDir, input)
    const [rawTags, entityRel, docRel] = await Promise.all([
      autoTagMessage(subject, { ...CHAT_ENRICH, model }).catch(() => undefined),
      autoRelMessage({ ...relSubject, contextNames }, { ...CHAT_ENRICH, model }).catch(() => undefined),
      resolveDocumentRel({
        turns: input.turns,
        today: input.today,
        baseDir: input.baseDir,
        contextPaths: universeOf(input.contextLog),
        excludePaths: input.excludePath ? [input.excludePath] : [],
        model,
      }).catch(() => undefined),
    ])
    const tags = rawTags
      ? rawTags
          .split(';')
          .map((tag) => tag.trim())
          .filter(Boolean)
      : undefined
    const rel = mergeDocumentRel(mergeRel(undefined, entityRel), docRel, input.baseDir, input.today)
    return {
      ...(tags && tags.length > 0 ? { tags } : {}),
      ...(rel && rel.length > 0 ? { rel } : {}),
    }
  } catch (error) {
    await logAIError({
      source: 'ai:chat',
      stage: 'live-enrich',
      message: error instanceof Error ? error.message : String(error),
    })
    return {}
  }
}

/**
 * Collect files associated with a chat for the Details rail: files clipped into
 * messages, recorded attachments, documents created by tools, and external links.
 */
export function chatFilesOf(input: {
  turns: readonly ConversationMessage[]
  attachments?: readonly Attachment[]
  createdPaths?: readonly string[]
  externalFiles?: readonly { url: string; title: string }[]
  baseDir: string
  day?: string | null
  savedPath?: string | null
}): ChatFileItem[] {
  const items: ChatFileItem[] = []
  const seen = new Set<string>()
  const push = (item: ChatFileItem) => {
    const key = `${item.kind}:${item.href.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    items.push(item)
  }

  const clipNames = new Set<string>()
  for (const turn of input.turns) {
    if (turn.role !== 'user') continue
    for (const file of splitChatFiles(turn.content).files) {
      clipNames.add(file.name.toLowerCase())
      push({ name: file.name, href: file.url, kind: 'clipped' })
    }
  }

  for (const attachment of input.attachments ?? []) {
    const name = attachment.file.trim()
    if (!name || clipNames.has(name.toLowerCase())) continue
    const href = input.savedPath
      ? `/docs/_api/file/${[...input.savedPath.split('/').slice(0, -1), ...name.split('/')].map(encodeURIComponent).join('/')}`
      : input.day
        ? `/chat/files/${input.day}/${encodeURIComponent(name)}`
        : ''
    if (!href) continue
    push({ name, href, kind: 'attachment' })
  }

  for (const created of input.createdPaths ?? []) {
    const relative = path.isAbsolute(created) ? path.relative(input.baseDir, created) : created
    if (!relative || relative.startsWith('..')) continue
    const posix = relative.split(path.sep).join('/')
    push({
      name: path.basename(posix),
      href: explorerHref(posix),
      kind: 'created',
      path: posix,
    })
  }

  for (const external of input.externalFiles ?? []) {
    push({
      name: external.title || external.url,
      href: external.url,
      kind: 'external',
    })
  }

  return items
}
