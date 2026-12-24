import { Button } from '@mantine/core'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { contextAdjustmentText, type ContextAdjustment } from '#universal/ai/contextAdjustment.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import type { LinkKind } from '../../../service/handler/links/types.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { LinkIcon } from '../links/linkIcon.tsx'
import { meetingHref } from '../meetings/route.ts'
import { messageHref } from '../messages/messageRoute.ts'
import { GraphQLQueries } from './chatActivity.tsx'
import { ContextPinPicker } from './ContextPinPicker.tsx'
import { chatHref } from './routes.ts'

/**
 * What sky is reading — current context budget, pronounced Pinned group,
 * Gathered by Sky documents, collapsible Left Out records, and Turn History.
 *
 * Pinned files sit in their own accent-tinted card at the top with a live
 * notebook search picker so steering context takes two keystrokes. Every
 * move (pin, unpin, drop, restore) reassembles the thread's context at once
 * so the next message answers from the exact set shown here.
 */
export interface ContextDoc {
  path: string
  tokens: number
  score?: number
  pinned?: true
  /** True when explicitly pinned by the person (distinct from system-pinned goals/decisions). */
  userPinned?: true
  /** Explicit pin origin from server (`user` vs automatic strategic spine `core`). */
  pinnedBy?: 'user' | 'core'
  cut?: string
  via?: 'reserve'
  title?: string
  kind?: LinkKind
  date?: string
  subtitle?: string
}

export interface TurnStats {
  kept: number
  pruned: number
  excluded: number
  docTokens: number
  budget?: number
  requestBudget?: number
  reused?: boolean
}

export interface ToolCall {
  tool: string
  input?: string
  outcome: 'ok' | 'error' | 'denied'
  tokens?: number
}

/** A probability as the page says it: 0.04 → 4%. */
const percent = (p: number) => `${Math.round(p * 100)}%`

/** One turn of the story — mirrors handler/chat/timeline.ts. */
export interface TimelineEntry {
  adjustment?: ContextAdjustment
  turn: number
  when: string | null
  kind: 'seed' | 'grew' | 'same' | 'closed' | 'skipped' | 'failed'
  searches: number
  queries?: string[]
  stats?: TurnStats
  found?: number
  added: ContextDoc[]
  pushedOut: ContextDoc[]
  /** The turn's first request as the provider counted it, when known */
  requestTokens?: number
  tools: ToolCall[]
  errors: string[]
  /** The preflight's verdict on the message, when one ran */
  preflight?: { needsNotebook: number; skipped: boolean; model: string; ms: number }
}

export interface ThreadContext {
  turn: number
  documents: number
  stats: TurnStats | null
  kept: ContextDoc[]
  cut: ContextDoc[]
  log: TimelineEntry[]
}

export type ContextAction = 'pin' | 'exclude' | 'release'

/** The thread's context, re-read whenever the thread's turn count or context version moves. */
export function useThreadContext(id: string, version: number, open: boolean) {
  const [context, setContext] = useState<ThreadContext | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !id) return
    let alive = true
    fetch(`/chat/${id}/context`)
      .then(async (r) => {
        if (!alive) return
        if (r.ok) {
          setContext((await r.json()) as ThreadContext)
          setNote(null)
        } else {
          setContext(null)
          const body = (await r.json().catch(() => ({}))) as { message?: string }
          // A brand-new thread before its first message is a clean empty state, not an error.
          if (r.status === 404 && body.message === 'no such thread') setNote(null)
          else setNote(body.message ?? `The service answered ${r.status}.`)
        }
      })
      .catch(() => alive && setNote("Couldn't reach sky — is the service running?"))
    return () => {
      alive = false
    }
  }, [id, version, open])

  const act = useCallback(
    async (action: ContextAction, path: string) => {
      const r = await fetch(`/chat/${id}/context`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, path }),
      }).catch(() => null)
      if (!r) return setNote("Couldn't reach sky — is the service running?")
      if (r.ok) {
        setContext((await r.json()) as ThreadContext)
        setNote(null)
      } else {
        const body = (await r.json().catch(() => ({}))) as { message?: string }
        setNote(body.message ?? `The service answered ${r.status}.`)
      }
    },
    [id],
  )

  return { context, note, act }
}

export function tokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n)
}

function docHref(relPath: string): string {
  return meetingHref(relPath) ?? messageHref(relPath) ?? chatHref(relPath) ?? fileHref(relPath)
}

function fallbackTitle(relPath: string): string {
  const slash = relPath.lastIndexOf('/')
  const base = (slash >= 0 ? relPath.slice(slash + 1) : relPath).replace(/\.md$/i, '')
  const stripped = base.replace(/^\d{4}-\d{2}-\d{2}_\d{4,6}_/, '').replace(/^\d{1,3}-\d{2}_/, '')
  return stripped.replace(/[-_]+/g, ' ').trim() || base
}

function fallbackSubtitle(relPath: string): string {
  const slash = relPath.lastIndexOf('/')
  return slash >= 0 ? relPath.slice(0, slash) : 'Note'
}

function fallbackKind(relPath: string): LinkKind {
  const lower = relPath.toLowerCase()
  if (lower.includes('/ai-chats/')) return 'chat'
  if (lower.includes('/meetings/')) return 'meeting'
  if (lower.includes('/messages/')) return 'message'
  if (lower.includes('/journals/') || lower.includes('/journal/')) return 'journal'
  if (lower.endsWith('/day.md')) return 'day'
  if (lower.startsWith('people/') || lower.startsWith('people-old/')) return 'person'
  if (lower.startsWith('orgs/')) return 'org'
  if (lower.startsWith('groups/')) return 'group'
  if (lower.startsWith('places/')) return 'place'
  if (lower.startsWith('projects/')) return 'project'
  if (lower.startsWith('library/')) return 'library'
  return 'note'
}

function titleOf(doc: ContextDoc): string {
  return doc.title || fallbackTitle(doc.path)
}

function subtitleOf(doc: ContextDoc): string {
  return doc.subtitle || fallbackSubtitle(doc.path)
}

function kindOf(doc: ContextDoc): LinkKind {
  return doc.kind ?? fallbackKind(doc.path)
}

// -----------------------------------------------------------------------------
// Compact inline icons
// -----------------------------------------------------------------------------

function PinIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1Z" />
    </svg>
  )
}

function DropIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  )
}

function RestoreIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  )
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className="sky-ctx-chevron"
      data-open={open || undefined}
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 3.5 4.5 4.5L6 12.5" />
    </svg>
  )
}

// -----------------------------------------------------------------------------
// Context document rows
// -----------------------------------------------------------------------------

function cutLabel(cut: string): string {
  if (cut === 'excluded by you') return 'Dropped by you'
  if (cut === 'budget') return 'Over budget'
  if (cut === 'floor') return 'Low relevance'
  return cut
}

function ContextDocRow({
  doc,
  busy,
  readOnly,
  canUnpin,
  onAct,
}: {
  doc: ContextDoc
  busy: boolean
  readOnly: boolean
  canUnpin: boolean
  onAct?: (action: ContextAction, path: string) => void
}) {
  const byHand = doc.cut === 'excluded by you'
  const showActions = !readOnly && Boolean(onAct)
  return (
    <li
      className="sky-ctx-doc-row"
      data-pinned={doc.pinned || undefined}
      data-cut={Boolean(doc.cut) || undefined}
      data-readonly={!showActions || undefined}
    >
      <LinkIcon kind={kindOf(doc)} />
      <div className="sky-ctx-doc-body">
        <a
          className="sky-ctx-doc-title"
          href={docHref(doc.path)}
          target="_blank"
          rel="noreferrer"
          title={`${titleOf(doc)} (${doc.path})`}
          onClick={(e) => {
            if (e.detail > 0) e.currentTarget.blur()
          }}
        >
          {titleOf(doc)}
        </a>
        <div className="sky-ctx-doc-meta-row">
          <span className="sky-ctx-doc-meta">{subtitleOf(doc)}</span>
          {doc.via === 'reserve' && !doc.cut && <span className="sky-ctx-pill">Reserved</span>}
          {doc.cut && (
            <span className="sky-ctx-pill" data-kind={byHand ? 'excluded' : 'cut'}>
              {cutLabel(doc.cut)}
            </span>
          )}
        </div>
      </div>
      <div className="sky-ctx-doc-trail">
        <span className="sky-ctx-tok">{tokens(doc.tokens)}</span>
        {showActions && onAct && (
          <span className="sky-ctx-row-acts">
            {doc.cut ? (
              <button
                type="button"
                className="sky-ctx-act-btn"
                disabled={busy}
                aria-label={byHand ? `Let ${titleOf(doc)} back into context` : `Pin ${titleOf(doc)} in context`}
                title={byHand ? 'Let back into context' : 'Pin in context'}
                onClick={() => onAct(byHand ? 'release' : 'pin', doc.path)}
              >
                {byHand ? <RestoreIcon /> : <PinIcon />}
              </button>
            ) : (
              <>
                {doc.pinned ? (
                  canUnpin && (
                    <button
                      type="button"
                      className="sky-ctx-act-btn"
                      data-active="true"
                      disabled={busy}
                      aria-label={`Unpin ${titleOf(doc)}`}
                      title="Unpin file"
                      onClick={() => onAct('release', doc.path)}
                    >
                      <PinIcon filled />
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className="sky-ctx-act-btn"
                    disabled={busy}
                    aria-label={`Pin ${titleOf(doc)} in context`}
                    title="Pin in context"
                    onClick={() => onAct('pin', doc.path)}
                  >
                    <PinIcon />
                  </button>
                )}
                <button
                  type="button"
                  className="sky-ctx-act-btn"
                  data-danger="true"
                  disabled={busy}
                  aria-label={`Drop ${titleOf(doc)} from context`}
                  title="Drop from context"
                  onClick={() => onAct('exclude', doc.path)}
                >
                  <DropIcon />
                </button>
              </>
            )}
          </span>
        )}
      </div>
    </li>
  )
}

const GATHERED_SHOW = 30
const CORE_PIN_SHOW = 3

function DocList({
  docs,
  busy,
  readOnly,
  canUnpin,
  onAct,
}: {
  docs: ContextDoc[]
  busy: boolean
  readOnly: boolean
  canUnpin: (doc: ContextDoc) => boolean
  onAct?: (a: ContextAction, p: string) => void
}) {
  const [all, setAll] = useState(false)
  const shown = all || docs.length <= GATHERED_SHOW + 5 ? docs : docs.slice(0, GATHERED_SHOW)
  return (
    <>
      <ul className="sky-ctx-doc-list">
        {shown.map((doc) => (
          <ContextDocRow
            key={doc.path}
            doc={doc}
            busy={busy}
            readOnly={readOnly}
            canUnpin={canUnpin(doc)}
            onAct={onAct}
          />
        ))}
      </ul>
      {shown.length < docs.length && (
        <button type="button" className="sky-rail-more" onClick={() => setAll(true)}>
          Show all {docs.length}
        </button>
      )}
    </>
  )
}

// -----------------------------------------------------------------------------
// Turn History (newest first, quiet runs grouped, diagnostics & queries inside)
// -----------------------------------------------------------------------------

interface HistoryGroup {
  key: string
  entries: TimelineEntry[]
  quiet: boolean
}

function isQuietEntry(entry: TimelineEntry): boolean {
  return (
    (entry.kind === 'same' || entry.kind === 'skipped') &&
    entry.added.length === 0 &&
    entry.pushedOut.length === 0 &&
    entry.tools.length === 0 &&
    entry.errors.length === 0 &&
    (entry.queries?.length ?? 0) === 0 &&
    !entry.adjustment
  )
}

/** Group consecutive unchanged turns and order newest first for quick inspection. */
function groupHistory(log: TimelineEntry[]): HistoryGroup[] {
  const chronological: HistoryGroup[] = []
  for (const entry of log) {
    const quiet = isQuietEntry(entry)
    const prev = chronological.at(-1)
    if (quiet && prev?.quiet) {
      prev.entries.push(entry)
      prev.key = `${prev.entries[0]!.turn}-${entry.turn}`
    } else {
      chronological.push({ key: String(entry.turn), entries: [entry], quiet })
    }
  }
  return chronological.reverse()
}

function budgetLine(stats: TurnStats): string {
  return stats.budget ? `${tokens(stats.docTokens)} of ${tokens(stats.budget)}` : tokens(stats.docTokens)
}

function turnHeadline(group: HistoryGroup): {
  title: string
  sub: string | null
  when: string | null
  failed: boolean
} {
  if (group.entries.length > 1) {
    const first = group.entries[0]!
    const last = group.entries.at(-1)!
    const kept = last.stats?.kept
    return {
      title: `Turns ${first.turn}–${last.turn} · No new files read`,
      sub: kept !== undefined ? `Reused the same ${kept} ${kept === 1 ? 'file' : 'files'}` : 'Context unchanged',
      when: last.when,
      failed: false,
    }
  }
  const entry = group.entries[0]!
  const stats = entry.stats
  switch (entry.kind) {
    case 'seed':
      return {
        title: 'Read your notebook',
        sub: stats
          ? `${stats.kept} of ${entry.found ?? stats.kept} files fit · ${budgetLine(stats)}`
          : entry.queries?.length
            ? `${entry.queries.length} ${entry.queries.length === 1 ? 'query' : 'queries'}`
            : null,
        when: entry.when,
        failed: false,
      }
    case 'grew': {
      const parts: string[] = []
      if (entry.added.length > 0) parts.push(`+${entry.added.length} ${entry.added.length === 1 ? 'file' : 'files'}`)
      if (entry.pushedOut.length > 0) parts.push(`−${entry.pushedOut.length} cut`)
      if (entry.tools.length > 0) {
        const names = [...new Set(entry.tools.map((t) => toolDisplayName(t.tool)))]
        parts.push(`Used ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`)
      }
      return {
        title: entry.added.length > 0 ? 'Looked for more' : 'Looked again',
        sub: parts.length > 0 ? parts.join(' · ') : 'Nothing new',
        when: entry.when,
        failed: false,
      }
    }
    case 'same':
      return {
        title: 'No new files read',
        sub: stats ? `Reused the same ${stats.kept} ${stats.kept === 1 ? 'file' : 'files'}` : null,
        when: entry.when,
        failed: false,
      }
    case 'closed':
      return { title: 'Notebook closed', sub: 'Nothing read', when: entry.when, failed: false }
    case 'skipped':
      return {
        title: 'Skipped reading',
        sub: 'Message did not need your notebook',
        when: entry.when,
        failed: false,
      }
    case 'failed':
      return {
        title: "Couldn't gather",
        sub: entry.errors[0] ?? 'Context gather failed',
        when: entry.when,
        failed: true,
      }
  }
}

function TurnHistoryCard({ group, open, onToggle }: { group: HistoryGroup; open: boolean; onToggle: () => void }) {
  const { title, sub, when, failed } = turnHeadline(group)
  const single = group.entries.length === 1 ? group.entries[0]! : null
  const hasDetails =
    group.entries.length > 1 ||
    Boolean(
      single &&
      (single.added.length > 0 ||
        single.pushedOut.length > 0 ||
        single.tools.length > 0 ||
        single.errors.length > 0 ||
        (single.queries?.length ?? 0) > 0 ||
        single.preflight ||
        single.requestTokens !== undefined ||
        single.adjustment ||
        single.searches > 0),
    )

  return (
    <div className="sky-ctx-turn-card">
      <button
        type="button"
        className="sky-ctx-turn-head"
        aria-expanded={hasDetails ? open : undefined}
        disabled={!hasDetails}
        onClick={hasDetails ? onToggle : undefined}
      >
        <span
          className="sky-ctx-turn-dot"
          data-tone={failed ? 'failed' : group.quiet ? 'quiet' : 'done'}
          aria-hidden="true"
        />
        <span className="sky-ctx-turn-summary">
          <span className="sky-ctx-turn-title-row" data-quiet={group.quiet || undefined}>
            {when && <span className="sky-ctx-turn-time">{when}</span>}
            <span>{title}</span>
          </span>
          {sub && <span className="sky-ctx-turn-sub">{sub}</span>}
        </span>
        {hasDetails && <ChevronIcon open={open} />}
      </button>

      {open && hasDetails && (
        <div className="sky-ctx-turn-body">
          {group.entries.length > 1 ? (
            <div className="sky-ctx-diag-lines">
              {group.entries.map((entry) => (
                <div key={entry.turn}>
                  Turn {entry.turn}
                  {entry.when ? ` (${entry.when})` : ''}:{' '}
                  {entry.preflight?.skipped
                    ? `skipped · ${percent(entry.preflight.needsNotebook)} chance`
                    : 'reused existing context'}
                </div>
              ))}
            </div>
          ) : (
            single && (
              <>
                {single.adjustment && (
                  <div className="sky-ctx-diag-line">{contextAdjustmentText(single.adjustment)}</div>
                )}
                {single.errors.map((error, i) => (
                  <div key={i} className="sky-tl-fate">
                    {error}
                  </div>
                ))}

                {single.added.length > 0 && (
                  <>
                    <div className="sky-ctx-turn-group-label">Added · {single.added.length}</div>
                    {single.added.map((doc) => (
                      <div key={doc.path} className="sky-ctx-delta-row" data-cut={Boolean(doc.cut) || undefined}>
                        <span className="sky-ctx-delta-mark" data-k="add">
                          +
                        </span>
                        <a
                          className="sky-ctx-delta-name"
                          href={docHref(doc.path)}
                          target="_blank"
                          rel="noreferrer"
                          title={doc.path}
                        >
                          {titleOf(doc)}
                        </a>
                        {doc.cut && <span className="sky-ctx-pill">didn’t fit</span>}
                        <span className="sky-ctx-tok">{tokens(doc.tokens)}</span>
                      </div>
                    ))}
                  </>
                )}

                {single.pushedOut.length > 0 && (
                  <>
                    <div className="sky-ctx-turn-group-label">Pushed Out by Budget · {single.pushedOut.length}</div>
                    {single.pushedOut.map((doc) => (
                      <div key={doc.path} className="sky-ctx-delta-row" data-cut="true">
                        <span className="sky-ctx-delta-mark" data-k="cut">
                          −
                        </span>
                        <a
                          className="sky-ctx-delta-name"
                          href={docHref(doc.path)}
                          target="_blank"
                          rel="noreferrer"
                          title={doc.path}
                        >
                          {titleOf(doc)}
                        </a>
                        <span className="sky-ctx-tok">{tokens(doc.tokens)}</span>
                      </div>
                    ))}
                  </>
                )}

                {single.tools.length > 0 && (
                  <>
                    <div className="sky-ctx-turn-group-label">Tools Used</div>
                    <div className="sky-ctx-tools-wrap">
                      {single.tools.map((call, i) => (
                        <span
                          key={i}
                          className="sky-ctx-tool-chip"
                          data-outcome={call.outcome !== 'ok' ? call.outcome : undefined}
                          title={call.input}
                        >
                          <span>{toolDisplayName(call.tool)}</span>
                          {call.tokens !== undefined && <span className="sky-ctx-tool-tok">{tokens(call.tokens)}</span>}
                        </span>
                      ))}
                    </div>
                  </>
                )}

                {(single.preflight || single.requestTokens !== undefined || single.searches > 0) && (
                  <div className="sky-ctx-diag-lines">
                    {single.preflight && (
                      <div>
                        {single.preflight.skipped
                          ? `Judged to need nothing from your notebook · ${percent(single.preflight.needsNotebook)} chance`
                          : `Judged to need your notebook · ${percent(single.preflight.needsNotebook)} chance`}
                      </div>
                    )}
                    {single.searches > 0 && single.kind !== 'seed' && (
                      <div>
                        {single.searches} new {single.searches === 1 ? 'search' : 'searches'}
                      </div>
                    )}
                    {single.requestTokens !== undefined && (
                      <div>
                        Request {tokens(single.requestTokens)} tokens
                        {single.stats ? ` · docs ${budgetLine(single.stats)}` : ''}
                      </div>
                    )}
                  </div>
                )}

                <GraphQLQueries queries={single.queries ?? []} />
              </>
            )
          )}
        </div>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// ContextBody (embedded in ChatRail's Context tab and standalone ContextPanel)
// -----------------------------------------------------------------------------

export function ContextBody({
  context,
  note,
  busy,
  live,
  readOnly = false,
  onAct,
}: {
  context: ThreadContext | null
  note: string | null
  busy: boolean
  live: string | null
  readOnly?: boolean
  onAct?: (action: ContextAction, path: string) => Promise<void> | void
}) {
  const [filterOpen, setFilterOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [leftOutOpen, setLeftOutOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState<boolean | null>(null)
  const [showAllCorePins, setShowAllCorePins] = useState(false)
  const [expandedTurns, setExpandedTurns] = useState<Set<string>>(() => new Set())

  const keptAll = context?.kept ?? []
  const cutAll = context?.cut ?? []
  const log = context?.log ?? []
  const stats = context?.stats ?? null

  const pinnedAll = useMemo(() => keptAll.filter((d) => d.pinned), [keptAll])
  const gatheredAll = useMemo(() => keptAll.filter((d) => !d.pinned).toSorted((a, b) => b.tokens - a.tokens), [keptAll])
  // Distinguish explicit user pins from automatic strategic spine pins (goals/decisions/weekly plan).
  const isCorePin = useCallback(
    (d: ContextDoc) =>
      d.pinnedBy === 'core' || (d.pinnedBy === undefined && !d.userPinned && pinnedAll.some((p) => p.userPinned)),
    [pinnedAll],
  )
  const userPinnedAll = useMemo(
    () => pinnedAll.filter((d) => !isCorePin(d)).toSorted((a, b) => b.tokens - a.tokens),
    [pinnedAll, isCorePin],
  )
  const corePinnedAll = useMemo(
    () => pinnedAll.filter((d) => isCorePin(d)).toSorted((a, b) => b.tokens - a.tokens),
    [pinnedAll, isCorePin],
  )

  const q = filter.trim().toLowerCase()
  const matches = useCallback(
    (doc: ContextDoc) =>
      !q ||
      doc.path.toLowerCase().includes(q) ||
      titleOf(doc).toLowerCase().includes(q) ||
      subtitleOf(doc).toLowerCase().includes(q),
    [q],
  )

  const visibleUserPins = useMemo(() => userPinnedAll.filter(matches), [userPinnedAll, matches])
  const visibleCorePins = useMemo(() => corePinnedAll.filter(matches), [corePinnedAll, matches])
  const visibleGathered = useMemo(() => gatheredAll.filter(matches), [gatheredAll, matches])
  const visibleCut = useMemo(
    () =>
      cutAll
        .filter(matches)
        .toSorted((a, b) => Number(b.cut === 'excluded by you') - Number(a.cut === 'excluded by you')),
    [cutAll, matches],
  )

  const pinnedPaths = useMemo(() => new Set(pinnedAll.map((d) => d.path)), [pinnedAll])

  const pinnedTokens = useMemo(() => pinnedAll.reduce((sum, d) => sum + d.tokens, 0), [pinnedAll])
  const gatheredTokens = useMemo(() => gatheredAll.reduce((sum, d) => sum + d.tokens, 0), [gatheredAll])
  const totalTokens = stats?.docTokens ?? pinnedTokens + gatheredTokens
  const budget = stats?.budget ?? 0
  const pinnedPct = budget > 0 ? Math.min(100, (pinnedTokens / budget) * 100) : 0
  const gatheredPct = budget > 0 ? Math.min(100 - pinnedPct, (gatheredTokens / budget) * 100) : 0
  const totalPct = budget > 0 ? Math.min(100, Math.round((totalTokens / budget) * 100)) : 0

  const historyGroups = useMemo(() => groupHistory(log), [log])
  // Auto-open Turn History when the log is the only content (e.g. a query-only turn), else start collapsed.
  const isHistoryOpen = historyOpen ?? (keptAll.length === 0 && cutAll.length === 0 && log.length > 0)
  const defaultExpandedKey = historyGroups.find((g) => !g.quiet)?.key ?? historyGroups[0]?.key ?? null

  const handleAct = useCallback(
    async (action: ContextAction, targetPath: string) => {
      if (!onAct) return
      if (action === 'exclude') setLeftOutOpen(true)
      await onAct(action, targetPath)
    },
    [onAct],
  )

  const toggleTurn = (key: string) => {
    setExpandedTurns((prev) => {
      const next = new Set(prev)
      const currentlyOpen = next.size === 0 ? key === defaultExpandedKey : next.has(key)
      if (next.size === 0 && defaultExpandedKey) next.add(defaultExpandedKey)
      if (currentlyOpen) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const isTurnExpanded = (key: string) =>
    expandedTurns.size === 0 ? key === defaultExpandedKey : expandedTurns.has(key)

  const isPreTurnEmpty =
    !live &&
    !note &&
    (!context || (context.turn === 0 && log.length === 0 && gatheredAll.length === 0 && cutAll.length === 0))

  const shownCorePins =
    showAllCorePins || q || visibleCorePins.length <= CORE_PIN_SHOW + 1
      ? visibleCorePins
      : visibleCorePins.slice(0, CORE_PIN_SHOW)

  const renderPinnedCard = () => {
    if (pinnedAll.length === 0) return null
    const shownCount = visibleUserPins.length + visibleCorePins.length
    return (
      <section className="sky-ctx-pinned" data-section="pinned" aria-label="Pinned context files">
        <h2 className="sky-ctx-pinned-head">
          <PinIcon filled />
          <span>Pinned</span>
          <span className="sky-rail-count">{shownCount}</span>
          <span className="sky-ctx-pinned-sub">{tokens(pinnedTokens)} · always included</span>
        </h2>

        {shownCount === 0 ? (
          <p className="sky-chat-rail-note">No pinned files match “{filter}”.</p>
        ) : (
          <>
            {visibleUserPins.length > 0 && (
              <ul className="sky-ctx-doc-list">
                {visibleUserPins.map((doc) => (
                  <ContextDocRow
                    key={doc.path}
                    doc={doc}
                    busy={busy}
                    readOnly={readOnly}
                    canUnpin
                    onAct={onAct ? (action, p) => void handleAct(action, p) : undefined}
                  />
                ))}
              </ul>
            )}

            {visibleCorePins.length > 0 && (
              <>
                {visibleUserPins.length > 0 && <div className="sky-ctx-pinned-divider">Core · always kept</div>}
                <ul className="sky-ctx-doc-list">
                  {shownCorePins.map((doc) => (
                    <ContextDocRow
                      key={doc.path}
                      doc={doc}
                      busy={busy}
                      readOnly={readOnly}
                      canUnpin={false}
                      onAct={onAct ? (action, p) => void handleAct(action, p) : undefined}
                    />
                  ))}
                </ul>
                {shownCorePins.length < visibleCorePins.length && (
                  <button type="button" className="sky-rail-more" onClick={() => setShowAllCorePins(true)}>
                    Show all {visibleCorePins.length} core files
                  </button>
                )}
              </>
            )}
          </>
        )}

        {!readOnly && onAct && (
          <>
            <button
              type="button"
              className="sky-ctx-pin-trigger"
              disabled={busy}
              onClick={() => setPickerOpen((open) => !open)}
            >
              <PlusIcon />
              <span>Pin file</span>
            </button>
            {pickerOpen && (
              <ContextPinPicker
                excludePaths={pinnedPaths}
                disabled={busy}
                onPin={(p) => handleAct('pin', p)}
                onClose={() => setPickerOpen(false)}
              />
            )}
          </>
        )}
      </section>
    )
  }

  return (
    <div className="sky-ctx-body">
      {live && (
        <div className="sky-ctx-live-card" role="status">
          <span className="sky-ctx-live-dot" aria-hidden="true" />
          <div className="sky-ctx-live-text">
            <strong>Gathering context…</strong>
            <span>{live}</span>
          </div>
        </div>
      )}

      {note && !live && (
        <div className="sky-ctx-notice" role="status">
          {note}
        </div>
      )}

      {isPreTurnEmpty ? (
        <>
          {renderPinnedCard()}
          <div className="sky-ctx-empty-card">
            <p className="sky-ctx-empty-title">No notebook files gathered yet</p>
            <p className="sky-ctx-empty-copy">
              {readOnly
                ? 'No saved reading context was recorded for this chat.'
                : 'As you talk, Sky automatically gathers relevant notes, people, meetings, and messages here.'}
            </p>
            {!readOnly && onAct && pinnedAll.length === 0 && (
              <>
                <button
                  type="button"
                  className="sky-ctx-pin-trigger sky-ctx-pin-trigger-accent"
                  disabled={busy}
                  onClick={() => setPickerOpen((open) => !open)}
                >
                  <PlusIcon />
                  <span>Pin file before starting</span>
                </button>
                {pickerOpen && (
                  <ContextPinPicker
                    excludePaths={pinnedPaths}
                    disabled={busy}
                    onPin={(p) => handleAct('pin', p)}
                    onClose={() => setPickerOpen(false)}
                  />
                )}
              </>
            )}
          </div>
        </>
      ) : (
        context && (
          <>
            {/* Budget meter */}
            {(budget > 0 || totalTokens > 0) && (
              <div className="sky-ctx-budget">
                <div className="sky-ctx-budget-top">
                  <span className="sky-ctx-budget-primary">
                    {tokens(totalTokens)}
                    {budget > 0 ? <span> / {tokens(budget)} tokens</span> : <span> tokens</span>}
                  </span>
                  <span className="sky-ctx-budget-files">
                    {keptAll.length} in{cutAll.length > 0 ? ` · ${cutAll.length} out` : ''}
                  </span>
                </div>
                {budget > 0 && (
                  <div className="sky-ctx-budget-track" aria-hidden="true">
                    {pinnedPct > 0 && (
                      <div className="sky-ctx-budget-fill-pinned" style={{ width: `${pinnedPct.toFixed(1)}%` }} />
                    )}
                    {gatheredPct > 0 && (
                      <div
                        className="sky-ctx-budget-fill"
                        style={{ width: `${gatheredPct.toFixed(1)}%` }}
                        data-warn={totalPct >= 80 || undefined}
                      />
                    )}
                  </div>
                )}
                {pinnedAll.length > 0 && gatheredAll.length > 0 && (
                  <div className="sky-ctx-budget-legend">
                    <span className="sky-ctx-legend-item">
                      <span className="sky-ctx-legend-swatch" data-kind="pinned" />
                      Pinned {tokens(pinnedTokens)}
                    </span>
                    <span className="sky-ctx-legend-item">
                      <span className="sky-ctx-legend-swatch" data-kind="gathered" />
                      Gathered {tokens(gatheredTokens)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Pronounced Pinned group */}
            {renderPinnedCard()}

            {/* Gathered by Sky / In Context (open by default) */}
            {(gatheredAll.length > 0 || pinnedAll.length === 0) && (
              <section className="sky-rail-sec" data-section="in-context">
                <h2 className="sky-rail-sec-h">
                  <span>{pinnedAll.length > 0 ? 'Gathered by Sky' : readOnly ? 'What Sky Saw' : 'In Context'}</span>
                  <span className="sky-rail-count">{visibleGathered.length}</span>
                  <span className="sky-ctx-sec-actions">
                    {gatheredAll.length > 0 && <span className="sky-ctx-sec-subtotal">{tokens(gatheredTokens)}</span>}
                    {keptAll.length + cutAll.length > 0 && (
                      <button
                        type="button"
                        className="sky-ctx-sec-icon-btn"
                        aria-expanded={filterOpen}
                        aria-label="Filter context files"
                        title="Filter context files"
                        onClick={() => {
                          setFilterOpen((open) => {
                            if (open) setFilter('')
                            return !open
                          })
                        }}
                      >
                        <SearchIcon />
                      </button>
                    )}
                  </span>
                </h2>

                {filterOpen && (
                  <div className="sky-ctx-filter-wrap">
                    <input
                      type="search"
                      className="sky-ctx-filter-input"
                      value={filter}
                      onChange={(e) => setFilter(e.currentTarget.value)}
                      placeholder="Filter by title, type, or path…"
                      aria-label="Filter context files"
                      autoFocus
                    />
                  </div>
                )}

                {visibleGathered.length === 0 ? (
                  <p className="sky-rail-empty">
                    {q ? `Nothing matches “${filter}”.` : 'No notebook files in context.'}
                  </p>
                ) : (
                  <DocList
                    docs={visibleGathered}
                    busy={busy}
                    readOnly={readOnly}
                    canUnpin={() => false}
                    onAct={onAct ? (action, p) => void handleAct(action, p) : undefined}
                  />
                )}

                {readOnly ? (
                  <p className="sky-chat-rail-note">
                    Recorded from this chat’s saved log. Send a follow-up to adjust context.
                  </p>
                ) : (
                  onAct &&
                  pinnedAll.length === 0 && (
                    <>
                      <button
                        type="button"
                        className="sky-ctx-pin-trigger"
                        disabled={busy}
                        onClick={() => setPickerOpen((open) => !open)}
                      >
                        <PlusIcon />
                        <span>Pin file</span>
                      </button>
                      {pickerOpen && (
                        <ContextPinPicker
                          excludePaths={pinnedPaths}
                          disabled={busy}
                          onPin={(p) => handleAct('pin', p)}
                          onClose={() => setPickerOpen(false)}
                        />
                      )}
                    </>
                  )
                )}
              </section>
            )}

            {readOnly && gatheredAll.length === 0 && pinnedAll.length > 0 && (
              <p className="sky-chat-rail-note">
                Recorded from this chat’s saved log. Send a follow-up to adjust context.
              </p>
            )}

            {/* Collapsible Left Out */}
            {cutAll.length > 0 && (
              <section className="sky-rail-sec" data-section="left-out">
                <button
                  type="button"
                  className="sky-ctx-disclosure-btn"
                  aria-expanded={leftOutOpen}
                  onClick={() => setLeftOutOpen((open) => !open)}
                >
                  <span>Left Out</span>
                  <span className="sky-rail-count">{visibleCut.length}</span>
                  <ChevronIcon open={leftOutOpen} />
                </button>
                {leftOutOpen && (
                  <div className="sky-ctx-disclosure-body">
                    {visibleCut.length === 0 ? (
                      <p className="sky-rail-empty">No excluded files match “{filter}”.</p>
                    ) : (
                      <DocList
                        docs={visibleCut}
                        busy={busy}
                        readOnly={readOnly}
                        canUnpin={() => false}
                        onAct={onAct ? (action, p) => void handleAct(action, p) : undefined}
                      />
                    )}
                  </div>
                )}
              </section>
            )}

            {/* Collapsible Turn History */}
            {log.length > 0 && (
              <section className="sky-rail-sec" data-section="turn-history">
                <button
                  type="button"
                  className="sky-ctx-disclosure-btn"
                  aria-expanded={isHistoryOpen}
                  onClick={() => setHistoryOpen(!isHistoryOpen)}
                >
                  <span>Turn History</span>
                  <span className="sky-rail-count">{log.length}</span>
                  <ChevronIcon open={isHistoryOpen} />
                </button>
                {isHistoryOpen && (
                  <div className="sky-ctx-disclosure-body sky-tl">
                    {historyGroups.map((group) => (
                      <Fragment key={group.key}>
                        <TurnHistoryCard
                          group={group}
                          open={isTurnExpanded(group.key)}
                          onToggle={() => toggleTurn(group.key)}
                        />
                      </Fragment>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )
      )}
    </div>
  )
}

export function ContextPanel({
  id,
  version,
  busy,
  live,
  onClose,
}: {
  id: string
  /** Moves whenever the thread's context may have changed — the panel re-reads on it */
  version: number
  busy: boolean
  /** The step under way while a reply is prepared, or null between turns */
  live: string | null
  onClose: () => void
}) {
  const { context, note, act } = useThreadContext(id, version, true)

  return (
    <aside className="sky-panel">
      <div className="sky-panel-head">
        <span className="sky-panel-title">Context</span>
        <Button size="compact-sm" onClick={onClose} aria-label="Close context">
          ×
        </Button>
      </div>
      <ContextBody context={context} note={note} busy={busy} live={live} onAct={act} />
    </aside>
  )
}
