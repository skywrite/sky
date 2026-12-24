/**
 * Enrich raw context document records with human-readable titles, record kinds,
 * short metadata subtitles, dates, and whether the person pinned them by hand.
 *
 * Uses the live `MarkdownStore` when available (O(1) lookup by absolute path)
 * and falls back cleanly to path heuristics when the store is absent or the
 * file is not indexed yet.
 */

import * as path from 'node:path'
import type { ContextDocRecord } from '#shared/models/Chat/document/ContextLog/mod.ts'
import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { isActionPath } from '#shared/nbfs/mod.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { docDate, docTitle } from '../home/docMeta.ts'
import type { LinkKind } from '../links/types.ts'
import type { TimelineEntry } from './timeline.ts'

export interface EnrichedContextDoc extends ContextDocRecord {
  title: string
  kind: LinkKind
  date?: string
  subtitle: string
  /** True when the person explicitly pinned this file (distinct from system-pinned goals/decisions). */
  userPinned?: true
  /** Distinguishes explicit user pins from automatic strategic spine pins (goals, decisions, week plan). */
  pinnedBy?: 'user' | 'core'
}

export interface EnrichedTimelineEntry extends Omit<TimelineEntry, 'added' | 'pushedOut'> {
  added: EnrichedContextDoc[]
  pushedOut: EnrichedContextDoc[]
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function shortDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return ymd
  return `${SHORT_MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`
}

function firstText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) {
    const joined = value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(', ')
    return joined || undefined
  }
  return undefined
}

function projectNameFromPath(relPath: string): string | undefined {
  const m = /^projects\/(?:[^/]+\/)?([^/]+)\//i.exec(relPath)
  if (!m?.[1]) return undefined
  const segment = m[1]
  if (/^(?:open|closed|active|archive|archived|paused|drafts)$/i.test(segment)) {
    const nested = /^projects\/[^/]+\/([^/]+)\//i.exec(relPath)
    return nested?.[1]?.replace(/[-_]+/g, ' ').trim()
  }
  return segment.replace(/[-_]+/g, ' ').trim()
}

function inferKind(relPath: string, entityType?: string): LinkKind {
  if (entityType === 'person') return 'person'
  if (entityType === 'org') return 'org'
  if (entityType === 'group') return 'group'
  if (entityType === 'place') return 'place'
  if (entityType === 'project') return 'project'

  const lower = relPath.toLowerCase()
  for (const kind of ['video', 'meeting', 'message'] as const) {
    if (isActionPath(kind, relPath) || new RegExp(`/(?:[^/]*_)?${kind}_`, 'i').test(relPath)) return kind
  }
  if (lower.includes('/ai-chats/')) return 'chat'
  if (lower.includes('/journals/') || lower.includes('/journal/') || /\/journal_/.test(lower)) return 'journal'
  if (lower.endsWith('/day.md') || /\/\d{4}-\d{2}-\d{2}\.md$/.test(lower)) return 'day'
  if (lower.startsWith('people/') || lower.startsWith('people-old/')) return 'person'
  if (lower.startsWith('orgs/')) return 'org'
  if (lower.startsWith('groups/')) return 'group'
  if (lower.startsWith('places/')) return 'place'
  if (lower.startsWith('library/')) return 'library'
  if (lower.startsWith('projects/')) {
    return /\/_project\/overview\.md$/i.test(lower) ? 'project' : 'note'
  }
  return 'note'
}

function humanizeFilename(relPath: string): string {
  const base = path.posix.basename(relPath, '.md')
  // Strip timestamp prefixes like `14-22_`, `2026-12-20_142230_`, `09_planning_`
  const stripped = base
    .replace(/^\d{4}-\d{2}-\d{2}_\d{4,6}_/, '')
    .replace(/^\d{1,3}-\d{2}_/, '')
    .replace(/^(?:email|slack|imessage|whatsapp|sms|message|meeting|video|journal)_/i, '')
  const cleaned = stripped.replace(/[-_]+/g, ' ').trim()
  return cleaned || base
}

function messageMedium(doc: Document | undefined, relPath: string): string {
  const raw = firstText(doc?.yaml['medium']) ?? firstText(doc?.yaml['source']) ?? ''
  const lower = `${raw} ${path.posix.basename(relPath)}`.toLowerCase()
  if (lower.includes('gmail') || lower.includes('email') || lower.includes('mail')) return 'Email'
  if (lower.includes('slack')) return 'Slack'
  if (lower.includes('imessage')) return 'iMessage'
  if (lower.includes('whatsapp')) return 'WhatsApp'
  if (lower.includes('signal')) return 'Signal'
  if (lower.includes('telegram')) return 'Telegram'
  if (lower.includes('linkedin')) return 'LinkedIn'
  return 'Message'
}

function resolveTitle(relPath: string, kind: LinkKind, doc: Document | undefined, date?: string): string {
  if (kind === 'day' && date) {
    const custom = doc ? firstText(doc.yaml['title']) || firstText(doc.yaml['summary']) : undefined
    return custom || `${shortDate(date)} Daily Note`
  }
  if (kind === 'person' || kind === 'org' || kind === 'group' || kind === 'place') {
    const name = doc ? firstText(doc.yaml['name']) : undefined
    if (name) return name
  }
  if (kind === 'project') {
    const name = doc ? firstText(doc.yaml['name']) || firstText(doc.yaml['title']) : undefined
    if (name) return name
    const fromDir = projectNameFromPath(relPath)
    if (fromDir) return fromDir
  }
  if (doc) {
    const title = docTitle(doc, relPath)
    // If docTitle fell back to the raw filename, humanize it nicely.
    if (title !== path.basename(relPath, '.md')) return title
  }
  if (/\/plan\.md$/i.test(relPath) && /^time\//i.test(relPath)) {
    const week = /\/(W\d{2})\//i.exec(relPath)?.[1]
    return week ? `${week} Weekly Plan` : 'Weekly Plan'
  }
  return humanizeFilename(relPath)
}

function resolveSubtitle(
  relPath: string,
  kind: LinkKind,
  doc: Document | undefined,
  store: MarkdownStore | null | undefined,
  absPath: string,
  date?: string,
): string {
  const dated = (label: string) => (date ? `${label} · ${shortDate(date)}` : label)
  switch (kind) {
    case 'person': {
      const person = store?.people.findByPath(absPath)
      const org = person
        ? [...new Set([person.org, ...person.orgs.current].map(firstText).filter(Boolean))].join(', ')
        : firstText(doc?.yaml['org'])
      return org ? `Person · ${org}` : 'Person'
    }
    case 'org':
      return 'Organization'
    case 'group':
      return 'Group'
    case 'project':
      return 'Project'
    case 'place':
      return 'Place'
    case 'meeting':
      return dated('Meeting')
    case 'message':
      return dated(messageMedium(doc, relPath))
    case 'chat':
      return dated('Chat')
    case 'journal':
      return dated('Journal')
    case 'video':
      return dated('Video')
    case 'day':
      return dated('Day')
    case 'library':
      return 'Library'
    case 'note': {
      const lower = relPath.toLowerCase()
      if (lower.startsWith('goals/')) return 'Goal'
      if (lower.startsWith('decisions/')) return 'Decision'
      if (/\/plan\.md$/i.test(lower) && lower.startsWith('time/')) return 'Weekly Plan'
      if (lower.startsWith('projects/')) {
        const proj = projectNameFromPath(relPath)
        return proj ? `Project · ${proj}` : 'Project note'
      }
      return dated('Note')
    }
  }
}

export interface ContextMetaOptions {
  baseDir: string
  markdownStore?: MarkdownStore | null
  userPinned?: ReadonlySet<string>
}

function isCorePinPath(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  return (
    lower.startsWith('goals/') ||
    lower.startsWith('decisions/') ||
    (lower.startsWith('time/') && lower.endsWith('/plan.md'))
  )
}

export function enrichContextDoc(doc: ContextDocRecord, options: ContextMetaOptions): EnrichedContextDoc {
  const absPath = path.resolve(options.baseDir, doc.path)
  const hit = options.markdownStore?.findByPath(absPath)
  const kind = inferKind(doc.path, hit?.type)
  const parsedTime = parseTimePath(doc.path)
  const date =
    parsedTime?.kind === 'day'
      ? parsedTime.date.ymd
      : hit?.doc
        ? (parsedTime?.start.toString() ?? docDate(hit.doc, doc.path)?.ymd)
        : undefined
  const title = resolveTitle(doc.path, kind, hit?.doc, date)
  const subtitle = resolveSubtitle(doc.path, kind, hit?.doc, options.markdownStore, absPath, date)
  const hasExplicitUserPins = options.userPinned !== undefined
  const isUserPinned = hasExplicitUserPins
    ? options.userPinned!.has(doc.path)
    : Boolean(doc.pinned) && !isCorePinPath(doc.path)
  const pinnedBy: 'user' | 'core' | undefined = doc.pinned ? (isUserPinned ? 'user' : 'core') : undefined

  return {
    ...doc,
    title,
    kind,
    ...(date ? { date } : {}),
    subtitle,
    ...(isUserPinned ? { userPinned: true as const } : {}),
    ...(pinnedBy ? { pinnedBy } : {}),
  }
}

export function enrichContextPayload<
  T extends {
    kept: ContextDocRecord[]
    cut: ContextDocRecord[]
    log: TimelineEntry[]
  },
>(
  payload: T,
  options: ContextMetaOptions,
): Omit<T, 'kept' | 'cut' | 'log'> & {
  kept: EnrichedContextDoc[]
  cut: EnrichedContextDoc[]
  log: EnrichedTimelineEntry[]
} {
  return {
    ...payload,
    kept: payload.kept.map((doc) => enrichContextDoc(doc, options)),
    cut: payload.cut.map((doc) => enrichContextDoc(doc, options)),
    log: payload.log.map((entry) => ({
      ...entry,
      added: entry.added.map((doc) => enrichContextDoc(doc, options)),
      pushedOut: entry.pushedOut.map((doc) => enrichContextDoc(doc, options)),
    })),
  }
}
