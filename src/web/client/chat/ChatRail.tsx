/**
 * The redesigned right sidebar for Chat: a two-tab foldable rail
 * (`About` | `Context`). Hidden by default; opened from the header's
 * rail toggle chevron (`>`) and folded back from the same chevron in its
 * top-left corner alongside the segmented tabs.
 */

import './ChatRail.css'
import { Fragment, useEffect, useState } from 'react'
import type { ChatFileItem, ChatMetadataView } from '../../../service/handler/chat/enrichment.ts'
import type { ReplyThreadSummary } from '../../../service/handler/chat/replyThreads.ts'
import { ChipsInput } from '../frontmatter/ChipsInput.tsx'
import { type Backlink, fetchBacklinks } from '../frontmatter/complete.ts'
import { TYPE_MARKS } from '../frontmatter/kinds.ts'
import { hrefOf, OptionMark, useCompletions } from '../frontmatter/rows.tsx'
import { LinksInput } from '../links/links.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { ContextBody, type ThreadContext, useThreadContext } from './context.tsx'
import { chatHref } from './routes.ts'

export type ChatRailTab = 'about' | 'context'

export interface ChatRailBranch {
  key: string
  title: string
  turn: number
  /** Clickable href (e.g. `/thread/<id>` or `/<day>/chats/<slug>`) */
  href: string
  live?: boolean
}

function readableLabel(label: string): string {
  if (!label.includes('_') && !label.includes('-')) return label
  return label
    .split('_')
    .map((part) => part.replace(/-/g, ' ').trim())
    .filter((part) => part.length > 0)
    .join(' · ')
}

function fileKindLabel(kind: ChatFileItem['kind']): string {
  switch (kind) {
    case 'clipped':
      return 'clipped'
    case 'created':
      return 'created'
    case 'external':
      return 'external'
    case 'attachment':
      return 'attached'
  }
}

/** Backlinks pointing at the saved chat file, when one exists. */
function useSavedBacklinks(savedPath: string | null): { items: Backlink[]; total: number } {
  const [found, setFound] = useState<{ items: Backlink[]; total: number }>({ items: [], total: 0 })
  useEffect(() => {
    if (!savedPath) {
      setFound({ items: [], total: 0 })
      return
    }
    let alive = true
    void fetchBacklinks(savedPath).then((result) => {
      if (alive) setFound(result)
    })
    return () => {
      alive = false
    }
  }, [savedPath])
  return found
}

const BACKLINKS_SHOWN = 10

function ChatTagsEditor({
  tags,
  disabled,
  onChange,
}: {
  tags: string[]
  disabled?: boolean
  onChange: (next: string[]) => Promise<void>
}) {
  const [search, setSearch] = useState('')
  const items = useCompletions('tags', search, {})
  return (
    <ChipsInput
      className="sky-prop-tags sky-chat-rail-tags"
      chips={tags}
      options={items}
      search={search}
      onSearch={setSearch}
      onChange={(next) => {
        if (!disabled) void onChange(next)
      }}
      splitChars={[';', ',']}
      placeholder="Add tag…"
      ariaLabel="Tags"
      renderOption={(option) => (
        <span className="sky-prop-option">
          <OptionMark type={option.type} />
          <span className="sky-prop-option-label">{option.label ?? option.value}</span>
          {option.hint || option.count ? (
            <span className="sky-prop-option-hint">{option.hint ?? `${option.count} docs`}</span>
          ) : null}
        </span>
      )}
    />
  )
}

export function ChatRail({
  mode,
  threadId,
  contextVersion = 0,
  busy = false,
  liveStep = null,
  documents,
  metadata,
  metadataError,
  savingMetadata = false,
  savedContext = null,
  branches = [],
  replyThreads = [],
  onOpenReplyThread,
  onNavigate,
  onUpdateTags,
  onUpdateRel,
  onClose,
}: {
  mode: 'live' | 'saved'
  /** Live thread ID (for live Context API); omit for closed saved chats */
  threadId?: string
  contextVersion?: number
  busy?: boolean
  liveStep?: string | null
  documents: number | null
  metadata: ChatMetadataView | null
  metadataError?: string | null
  savingMetadata?: boolean
  /** Historical context for a closed saved chat */
  savedContext?: ThreadContext | null
  branches?: ChatRailBranch[]
  replyThreads?: ReplyThreadSummary[]
  onOpenReplyThread?: (thread: ReplyThreadSummary) => void
  onNavigate?: (to: string) => void
  onUpdateTags: (tags: string[]) => Promise<void>
  onUpdateRel: (rel: string[]) => Promise<void>
  onClose: () => void
}) {
  const [tab, setTab] = useState<ChatRailTab>('about')
  const [allBacklinks, setAllBacklinks] = useState(false)

  // Live context only fetches when the Context tab is active on a live thread.
  const liveContext = useThreadContext(
    threadId ?? '',
    contextVersion,
    mode === 'live' && Boolean(threadId) && tab === 'context',
  )
  const backlinks = useSavedBacklinks(metadata?.saved ?? null)

  // Escape folds the rail when no modal/dialog is open above it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"]')) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const tags = metadata?.tags ?? []
  const rel = metadata?.rel ?? []
  const files = metadata?.files ?? []
  const saves = metadata?.saves ?? true
  const enriching = metadata?.enriching === true
  const enrichedTurn = metadata?.enrichedTurn ?? 0
  const turns = metadata?.turns ?? 0

  const contextDocCount =
    documents ?? (mode === 'saved' ? (savedContext?.kept.length ?? null) : (liveContext.context?.kept.length ?? null))

  const shownBacklinks = allBacklinks ? backlinks.items : backlinks.items.slice(0, BACKLINKS_SHOWN)
  const hasThreadsOrBranches = branches.length > 0 || replyThreads.length > 0

  const enrichHint =
    mode === 'saved'
      ? 'Changes save directly to this chat file.'
      : !saves
        ? 'Temporary chats are not auto-enriched or filed.'
        : enriching
          ? 'Updating links & tags from your conversation…'
          : enrichedTurn > 0
            ? `Auto-enriched after turn ${enrichedTurn} · reconciled on save`
            : turns === 0
              ? 'Links and tags appear as your chat progresses, or add them anytime.'
              : 'Links and tags update after each turn and reconcile on save.'

  return (
    <aside className="sky-rail sky-chat-rail" aria-label="Chat sidebar">
      <div className="sky-rail-head">
        <RailToggle open openLabel="Show sidebar" closeLabel="Hide sidebar" onClick={onClose} />
        <div className="sky-chat-rail-tabs" role="tablist" aria-label="Chat sidebar views">
          <button type="button" role="tab" aria-selected={tab === 'about'} onClick={() => setTab('about')}>
            About
          </button>
          <button type="button" role="tab" aria-selected={tab === 'context'} onClick={() => setTab('context')}>
            <span>Context</span>
            {contextDocCount !== null && contextDocCount > 0 && (
              <span className="sky-chat-rail-tab-count">{contextDocCount}</span>
            )}
          </button>
        </div>
      </div>

      <div className="sky-chat-rail-scroll">
        {tab === 'about' ? (
          <>
            {metadataError && (
              <p className="sky-rail-problem" role="alert">
                {metadataError}
              </p>
            )}

            <section className="sky-rail-sec" data-section="links">
              <h2 className="sky-rail-sec-h">
                <span>Links</span>
                {rel.length > 0 && <span className="sky-rail-count">{rel.length}</span>}
                {mode === 'live' && enriching && (
                  <span className="sky-chat-enrich-status" data-working="true" role="status">
                    <span className="sky-chat-enrich-dot" aria-hidden="true" />
                    Updating…
                  </span>
                )}
              </h2>
              <LinksInput
                values={rel}
                file={metadata?.saved ?? undefined}
                readOnly={savingMetadata}
                onChange={onUpdateRel}
              />
            </section>

            <section className="sky-rail-sec" data-section="tags">
              <h2 className="sky-rail-sec-h">
                <span>Tags</span>
                {tags.length > 0 && <span className="sky-rail-count">{tags.length}</span>}
              </h2>
              <ChatTagsEditor tags={tags} disabled={savingMetadata} onChange={onUpdateTags} />
              <p className="sky-chat-rail-note">{enrichHint}</p>
            </section>

            <section className="sky-rail-sec" data-section="files">
              <h2 className="sky-rail-sec-h">
                <span>Files</span>
                {files.length > 0 && <span className="sky-rail-count">{files.length}</span>}
              </h2>
              {files.length === 0 ? (
                <p className="sky-rail-empty">No files clipped or created yet.</p>
              ) : (
                <ul className="sky-chat-rail-list">
                  {files.map((file) => (
                    <li key={`${file.kind}:${file.href}`} className="sky-chat-rail-item">
                      <a
                        href={file.href}
                        target={
                          file.kind === 'external' || file.kind === 'clipped' || file.kind === 'attachment'
                            ? '_blank'
                            : undefined
                        }
                        rel={
                          file.kind === 'external' || file.kind === 'clipped' || file.kind === 'attachment'
                            ? 'noreferrer'
                            : undefined
                        }
                        title={file.path ?? file.name}
                      >
                        {file.name}
                      </a>
                      <span className="sky-chat-rail-meta">{fileKindLabel(file.kind)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {hasThreadsOrBranches && (
              <section className="sky-rail-sec" data-section="branches-and-threads">
                <h2 className="sky-rail-sec-h">
                  <span>Branches &amp; Threads</span>
                  <span className="sky-rail-count">{branches.length + replyThreads.length}</span>
                </h2>
                <ul className="sky-chat-rail-list">
                  {branches.map((branch) => (
                    <li key={branch.key} className="sky-chat-rail-item">
                      <a
                        href={branch.href}
                        onClick={onNavigate ? (event) => inPlace(event, () => onNavigate(branch.href)) : undefined}
                      >
                        {branch.title}
                      </a>
                      <span className="sky-chat-rail-meta">
                        branch · turn {branch.turn}
                        {branch.live ? ' · live' : ''}
                      </span>
                    </li>
                  ))}
                  {replyThreads.map((thread) => {
                    const label = thread.title || `Thread on turn ${thread.turn}`
                    const meta = `thread · ${thread.replies} ${thread.replies === 1 ? 'reply' : 'replies'}`
                    const savedHref = thread.chat ? chatHref(thread.chat) : null
                    return (
                      <li
                        key={thread.id ?? thread.chat ?? `${thread.turn}:${thread.key}`}
                        className="sky-chat-rail-item"
                      >
                        {onOpenReplyThread ? (
                          <button
                            type="button"
                            className="sky-chat-rail-link-btn"
                            onClick={() => onOpenReplyThread(thread)}
                          >
                            {label}
                          </button>
                        ) : savedHref ? (
                          <a
                            href={savedHref}
                            onClick={onNavigate ? (event) => inPlace(event, () => onNavigate(savedHref)) : undefined}
                          >
                            {label}
                          </a>
                        ) : (
                          <span>{label}</span>
                        )}
                        <span className="sky-chat-rail-meta">{meta}</span>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}

            {backlinks.total > 0 && (
              <section className="sky-rail-sec" data-section="linked-from">
                <h2 className="sky-rail-sec-h">
                  <span>Linked From</span>
                  <span className="sky-rail-count">{backlinks.total}</span>
                </h2>
                <ul className="sky-backlinks">
                  {shownBacklinks.map((item) => {
                    const target = chatHref(item.path) ?? hrefOf(item.path)
                    return (
                      <Fragment key={item.path}>
                        <li>
                          <a
                            className="sky-backlink"
                            href={target}
                            onClick={onNavigate ? (event) => inPlace(event, () => onNavigate(target)) : undefined}
                          >
                            <span className="sky-prop-mark">{TYPE_MARKS[item.type] ?? ''}</span>
                            <span className="sky-backlink-label">{readableLabel(item.label)}</span>
                            <span className="sky-backlink-date">{item.date ? item.date.slice(5) : item.via}</span>
                          </a>
                        </li>
                      </Fragment>
                    )
                  })}
                </ul>
                {backlinks.items.length > BACKLINKS_SHOWN && !allBacklinks && (
                  <button type="button" className="sky-rail-more" onClick={() => setAllBacklinks(true)}>
                    {backlinks.total - BACKLINKS_SHOWN} more…
                  </button>
                )}
              </section>
            )}
          </>
        ) : (
          <ContextBody
            context={mode === 'saved' ? savedContext : liveContext.context}
            note={
              mode === 'saved'
                ? savedContext
                  ? null
                  : 'No saved reading context was recorded for this chat.'
                : liveContext.note
            }
            busy={busy}
            live={mode === 'live' ? liveStep : null}
            readOnly={mode === 'saved'}
            onAct={mode === 'live' ? liveContext.act : undefined}
          />
        )}
      </div>
    </aside>
  )
}
