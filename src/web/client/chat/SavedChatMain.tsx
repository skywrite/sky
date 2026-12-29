/**
 * Dedicated saved-chat view (`/<YYYY-MM-DD>/chats/<subpath>`).
 *
 * Opening a saved chat from Today, Search, People, Links, or Backlinks lands
 * here in the real Chat UI — without turning the chat into an active live
 * thread until the person sends a follow-up message. Tags and Links in the
 * Details rail write straight to the saved markdown file's YAML frontmatter.
 */

import './SavedChatMain.css'
import { ActionIcon, Button, Menu, Tooltip } from '@mantine/core'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BranchPoint } from '../../../service/handler/chat/branchPoint.ts'
import type { ChatMetadataView } from '../../../service/handler/chat/enrichment.ts'
import type { ReplyThreadSummary } from '../../../service/handler/chat/replyThreads.ts'
import type { SavedChatView } from '../../../service/handler/chat/savedChat.ts'
import { threadsChanged } from '../day/day.tsx'
import { shortLabel } from '../day/dayFiles.tsx'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import type { FileRemoval } from '../lib/useFileRemoval.ts'
import { inPlace } from '../shell/inPlace.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { turnsOf, TurnView } from './chat.tsx'
import { stagePendingReply, stagePendingSend } from './chatDraft.ts'
import { onChatLinkClick } from './chatLinks.ts'
import { renderChatMarkdown } from './chatMarkdown.ts'
import { ChatTurnNavigation } from './chatNavigation.tsx'
import { ChatRail, type ChatRailBranch } from './ChatRail.tsx'
import { ComposerEditor, type ComposerEditorHandle } from './composerEditor.tsx'
import { ReplySource } from './ReplySource.tsx'
import { chatHref } from './routes.ts'
import { useComposerRoom } from './useComposerRoom.ts'
import { useTapToWrite } from './useTapToWrite.ts'

const RETURN_TO_RE = /^\/(?:\d{4}-\d{2}-\d{2})?(?:\?review=\d{4}-\d{2}-\d{2})?$/

function backTargetOf(ymd: string, search: string, todayYmd?: string | null): { path: string; label: string } {
  const requested = new URLSearchParams(search).get('returnTo')
  if (requested && RETURN_TO_RE.test(requested)) {
    return {
      path: requested,
      label: requested.includes('?review=')
        ? 'Day Review'
        : requested === '/'
          ? 'Today'
          : shortLabel(requested.slice(1)),
    }
  }
  if (todayYmd && ymd === todayYmd) return { path: '/', label: 'Today' }
  return { path: `/${ymd}`, label: shortLabel(ymd) }
}

function returnQueryOf(search: string, fallbackDay: string, todayYmd?: string | null): string {
  const requested = new URLSearchParams(search).get('returnTo')
  if (requested === 'chat' || (requested && RETURN_TO_RE.test(requested))) {
    return `?returnTo=${encodeURIComponent(requested)}`
  }
  const dest = todayYmd && fallbackDay === todayYmd ? '/' : `/${fallbackDay}`
  return `?returnTo=${encodeURIComponent(dest)}`
}

export function SavedChatMain({
  ymd,
  slug,
  search,
  todayYmd,
  go,
  removal,
}: {
  ymd: string
  slug: string
  search: string
  todayYmd?: string | null
  go: (to: string, replace?: boolean) => void
  removal: FileRemoval
}) {
  const [view, setView] = useState<SavedChatView | null>(null)
  const [loading, setLoading] = useState(true)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [panel, setPanel] = useState(false)
  const [metaError, setMetaError] = useState<string | null>(null)
  const [savingMeta, setSavingMeta] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [continuing, setContinuing] = useState(false)
  const [branching, setBranching] = useState<string | null>(null)
  const [draftText, setDraftText] = useState('')

  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<ComposerEditorHandle>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const zoneRef = useRef<HTMLDivElement>(null)
  const navRef = useRef({ go, search, todayYmd })
  navRef.current = { go, search, todayYmd }
  useTapToWrite(boxRef, () => inputRef.current?.focusEnd())
  useComposerRoom(zoneRef)

  const back = useMemo(() => backTargetOf(ymd, search, todayYmd), [ymd, search, todayYmd])
  const currentHref = useMemo(() => {
    const encoded = slug
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
    return `/${ymd}/chats/${encoded}${search}`
  }, [ymd, slug, search])

  const load = useCallback(
    async (initial = false) => {
      if (initial) setLoading(true)
      setMissing(false)
      setLoadError(null)
      try {
        const response = await fetch(`/chat/saved?day=${encodeURIComponent(ymd)}&slug=${encodeURIComponent(slug)}`)
        if (response.status === 404) {
          setView(null)
          setMissing(true)
          setLoading(false)
          return
        }
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { message?: string }
          throw new Error(body.message ?? `Could not load this chat (${response.status}).`)
        }
        const body = (await response.json()) as SavedChatView | { liveThreadId: string }
        if ('liveThreadId' in body && body.liveThreadId) {
          const { go: nav, search: currentSearch, todayYmd: today } = navRef.current
          nav(`/thread/${encodeURIComponent(body.liveThreadId)}${returnQueryOf(currentSearch, ymd, today)}`, true)
          return
        }
        setView(body as SavedChatView)
        setMissing(false)
        setMetaError(null)
      } catch (error) {
        setLoadError((error as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [ymd, slug],
  )

  useEffect(() => {
    // Saved chats start with the sidebar closed by default; only reset when navigating to a different chat.
    setPanel(false)
    setDraftText('')
    setActionError(null)
    setMetaError(null)
    void load(true)
  }, [load])

  useEffect(() => {
    if (view) document.title = `sky:chat - ${view.title}`
    else if (loading) document.title = 'sky:chat - Loading chat'
    else document.title = 'sky:chat - Chat not found'
  }, [view, loading])

  const turns = useMemo(() => (view ? turnsOf(view) : []), [view])
  const summaryHtml = useMemo(() => {
    const text = view?.summarySection?.text?.trim()
    if (!text) return null
    try {
      return renderChatMarkdown(text)
    } catch {
      return null
    }
  }, [view?.summarySection?.text])

  const metadata: ChatMetadataView | null = useMemo(() => {
    if (!view) return null
    return {
      tags: view.tags,
      rel: view.rel,
      files: view.files,
      enriching: false,
      enrichedTurn: 0,
      turns: Math.floor(view.turns.length / 2),
      saves: true,
      saved: view.path,
    }
  }, [view])

  const railBranches: ChatRailBranch[] = useMemo(
    () =>
      (view?.branches ?? []).map((b) => ({
        key: b.chat,
        title: b.title || `Branch from turn ${b.turn}`,
        turn: b.turn,
        href: chatHref(b.chat) ?? fileHref(b.chat),
        live: false,
      })),
    [view?.branches],
  )

  const patchMetadata = useCallback(
    async (patch: { tags?: string[]; rel?: string[] }) => {
      if (!view) return
      setSavingMeta(true)
      setMetaError(null)
      try {
        const response = await fetch('/chat/saved/metadata', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: view.path, version: view.version, ...patch }),
        })
        const body = (await response.json().catch(() => ({}))) as {
          liveThreadId?: string
          tags?: string[]
          rel?: string[]
          version?: number
          message?: string
        }
        if (response.status === 409 && body.liveThreadId) {
          go(`/thread/${encodeURIComponent(body.liveThreadId)}${returnQueryOf(search, ymd, todayYmd)}`, true)
          return
        }
        if (response.status === 409) {
          await load()
          setMetaError('This chat file changed on disk, so it was reloaded. Please apply your change again.')
          return
        }
        if (!response.ok) {
          throw new Error(body.message ?? 'Could not save changes to this chat file.')
        }
        setView((prior) =>
          prior
            ? {
                ...prior,
                tags: body.tags ?? prior.tags,
                rel: body.rel ?? prior.rel,
                version: body.version ?? prior.version,
              }
            : prior,
        )
      } catch (error) {
        setMetaError((error as Error).message)
      } finally {
        setSavingMeta(false)
      }
    },
    [view, go, search, ymd, todayYmd, load],
  )

  const openAsLive = useCallback(async (): Promise<string | null> => {
    if (!view) return null
    const response = await fetch('/chat/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat: view.path }),
    })
    const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string }
    if (!response.ok || !body.id) {
      throw new Error(body.message ?? 'Could not reopen this chat.')
    }
    threadsChanged()
    return body.id
  }, [view])

  const submitFollowUp = useCallback(async () => {
    if (!view || continuing) return
    const text = (inputRef.current?.content() ?? draftText).trim()
    if (!text) return
    setContinuing(true)
    setActionError(null)
    try {
      const id = await openAsLive()
      if (!id) return
      stagePendingSend(id, text)
      go(`/thread/${encodeURIComponent(id)}${returnQueryOf(search, ymd, todayYmd)}`, true)
    } catch (error) {
      setActionError((error as Error).message)
      setContinuing(false)
    }
  }, [view, continuing, draftText, openAsLive, go, search, ymd, todayYmd])

  const branchFromSaved = useCallback(
    async (point: BranchPoint) => {
      if (!view || branching !== null) return
      const tab = window.open('', '_blank')
      if (tab) tab.document.title = 'sky:chat - New branch'
      setBranching(point.key)
      setActionError(null)
      try {
        const id = await openAsLive()
        if (!id) {
          tab?.close()
          return
        }
        const response = await fetch(`/chat/${encodeURIComponent(id)}/branch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(point),
        })
        const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string }
        if (!response.ok || !body.id) {
          throw new Error(body.message ?? 'Could not start a branch from this reply.')
        }
        threadsChanged()
        if (tab) tab.location.href = `/thread/${encodeURIComponent(body.id)}`
        else go(`/thread/${encodeURIComponent(body.id)}`)
      } catch (error) {
        tab?.close()
        setActionError((error as Error).message)
      } finally {
        setBranching(null)
      }
    },
    [view, branching, openAsLive, go],
  )

  const openSavedReplyThread = useCallback(
    async (point: BranchPoint, existing?: ReplyThreadSummary) => {
      if (existing?.chat) {
        go(chatHref(existing.chat) ?? fileHref(existing.chat))
        return
      }
      if (!view || continuing) return
      setContinuing(true)
      setActionError(null)
      try {
        const id = await openAsLive()
        if (!id) return
        stagePendingReply(id, point)
        go(`/thread/${encodeURIComponent(id)}${returnQueryOf(search, ymd, todayYmd)}`, true)
      } catch (error) {
        setActionError((error as Error).message)
        setContinuing(false)
      }
    },
    [view, continuing, openAsLive, go, search, ymd, todayYmd],
  )

  const leftAt = (point?: BranchPoint) =>
    point && view ? view.branches.filter((branch) => branch.turn === point.turn) : []

  const title = view?.title ?? (loading ? 'Loading chat…' : 'Chat not found')

  return (
    <div className="sky-main sky-main-rail" data-rail={panel ? 'open' : 'closed'}>
      <div className="sky-chat-column">
        <header className="sky-head sky-chat-head">
          <Button size="sm" className="sky-chat-back" onClick={() => go(back.path)} style={{ marginLeft: -10 }}>
            ‹ {back.label}
          </Button>
          <span className="sky-title" title={title}>
            {title}
          </span>
          {view && <span className="sky-saved-chat-badge">Saved</span>}
          {view && (
            <nav className="sky-tabs">
              {!panel && (
                <RailToggle
                  open={false}
                  openLabel="Show sidebar"
                  closeLabel="Hide sidebar"
                  onClick={() => setPanel(true)}
                />
              )}
              <Menu position="bottom-end" shadow="md" width={220}>
                <Menu.Target>
                  <ActionIcon size="lg" aria-label="More">
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => go(fileHref(view.path))}>Open in Explorer</Menu.Item>
                  <Menu.Item onClick={() => go('/collections?document=' + encodeURIComponent(view.path))}>
                    Manage collections
                  </Menu.Item>
                  <Menu.Divider />
                  <Menu.Item
                    color="red"
                    onClick={() =>
                      void removal.remove(view.path, {
                        after: back.path,
                        restore: currentHref,
                      })
                    }
                  >
                    Delete
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </nav>
          )}
        </header>

        <div className="sky-split">
          <div className="sky-split-main">
            <div className="sky-chat-viewport">
              <div className="sky-scroll" ref={scrollRef}>
                {loading ? (
                  <div className="sky-blank">
                    <p>Loading chat…</p>
                  </div>
                ) : missing ? (
                  <div className="sky-blank">
                    <p>
                      There is no saved chat at <code>{slug}</code> on {shortLabel(ymd)}.
                    </p>
                    <p>
                      <a href={back.path} onClick={(event) => inPlace(event, () => go(back.path))}>
                        Back to {back.label}
                      </a>
                    </p>
                  </div>
                ) : loadError || !view ? (
                  <div className="sky-blank">
                    <p role="alert">{loadError ?? 'This chat could not be opened.'}</p>
                    <Button size="sm" onClick={() => void load()}>
                      Retry
                    </Button>
                  </div>
                ) : (
                  <div className="sky-col">
                    {summaryHtml && (
                      <section className="sky-saved-summary" aria-label="Summary">
                        <h2 className="sky-saved-summary-head">Summary</h2>
                        <RenderedHtml className="sky-saved-summary-body sky-rendered" html={summaryHtml} />
                      </section>
                    )}

                    {view.replySource && <ReplySource source={view.replySource} />}
                    <div className="sky-chat-transcript" onClick={onChatLinkClick}>
                      {turns.map((turn, i) => {
                        const existingReply = turn.branchPoint
                          ? view.replyThreads.find(
                              (thread) =>
                                thread.turn === turn.branchPoint?.turn && thread.key === turn.branchPoint?.key,
                            )
                          : undefined
                        const turnBranches = turn.role === 'assistant' ? leftAt(turn.branchPoint) : []
                        return (
                          <Fragment key={i}>
                            <TurnView
                              turn={turn}
                              messageId={`saved-turn-${i}`}
                              streaming={false}
                              shared={i < view.inherited}
                              onReplyThread={
                                view.parent?.kind !== 'thread' && turn.branchPoint
                                  ? () => void openSavedReplyThread(turn.branchPoint!, existingReply)
                                  : undefined
                              }
                              replyThread={existingReply}
                              onBranch={
                                view.parent?.kind !== 'thread' && turn.role === 'assistant' && turn.branchPoint
                                  ? () => void branchFromSaved(turn.branchPoint!)
                                  : undefined
                              }
                              branching={branching !== null && branching === turn.branchPoint?.key}
                            />
                            {view.parent && view.inherited > 0 && i === view.inherited - 1 && (
                              <div className="sky-condensed">
                                — continues{' '}
                                <a
                                  href={view.parent.href ?? fileHref(view.parent.chat)}
                                  onClick={(event) =>
                                    inPlace(event, () => go(view.parent!.href ?? fileHref(view.parent!.chat)))
                                  }
                                >
                                  {view.parent.title ?? 'the chat it left'}
                                </a>{' '}
                                from turn {view.parent.turn} —
                              </div>
                            )}
                            {turnBranches.length > 0 && (
                              <div className="sky-condensed">
                                — {turnBranches.length === 1 ? 'a branch left here: ' : 'branches left here: '}
                                {turnBranches.map((branch, k) => {
                                  const branchUrl = chatHref(branch.chat) ?? fileHref(branch.chat)
                                  return (
                                    <Fragment key={branch.chat}>
                                      {k > 0 && ', '}
                                      <a href={branchUrl} onClick={(event) => inPlace(event, () => go(branchUrl))}>
                                        {branch.title ?? 'a saved chat'}
                                      </a>
                                    </Fragment>
                                  )
                                })}{' '}
                                —
                              </div>
                            )}
                          </Fragment>
                        )
                      })}
                    </div>

                    {actionError && (
                      <p className="sky-saved-problem" role="alert">
                        {actionError}
                      </p>
                    )}
                  </div>
                )}
              </div>
              {view && (
                <ChatTurnNavigation
                  chatId={view.path}
                  turns={turns}
                  scroll={scrollRef}
                  onNavigate={() => {}}
                  firstVisible={view.parent?.kind === 'thread' ? view.inherited : 0}
                  visible={turns.length > 0}
                />
              )}
            </div>

            {view && (
              <div className="sky-composer-zone" ref={zoneRef}>
                <div className="sky-composer" ref={boxRef}>
                  <div
                    className="sky-composer-shell"
                    onClick={(event) => {
                      if (continuing) return
                      if (!event.currentTarget.contains(event.target as Element)) return
                      if ((event.target as Element).closest('button, a, input, [role="textbox"]')) return
                      inputRef.current?.focusEnd()
                    }}
                  >
                    <div className="sky-composer-row">
                      <div className="sky-input">
                        <ComposerEditor
                          ref={inputRef}
                          text={draftText}
                          placeholder="Continue this chat…"
                          disabled={continuing}
                          onText={setDraftText}
                          onSubmit={() => void submitFollowUp()}
                        />
                      </div>
                      <Tooltip
                        label={
                          <>
                            Enter to send
                            <br />
                            Shift+Enter for a new line
                          </>
                        }
                        withArrow
                        openDelay={350}
                      >
                        <ActionIcon
                          variant="primary"
                          aria-label="Send"
                          disabled={continuing || draftText.trim().length === 0}
                          onClick={() => void submitFollowUp()}
                        >
                          ↑
                        </ActionIcon>
                      </Tooltip>
                    </div>
                  </div>
                  <p className="sky-saved-composer-hint">
                    {continuing ? 'Reopening chat…' : 'Sending a message reopens this chat as a live thread.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {panel && view && (
        <ChatRail
          mode="saved"
          documents={view.kept ?? view.documents}
          metadata={metadata}
          metadataError={metaError}
          savingMetadata={savingMeta}
          savedContext={view.context}
          branches={railBranches}
          replyThreads={view.replyThreads}
          onOpenReplyThread={
            view.parent?.kind === 'thread'
              ? undefined
              : (thread) => {
                  const target = thread.chat ? (chatHref(thread.chat) ?? fileHref(thread.chat)) : null
                  if (target) go(target)
                }
          }
          onNavigate={go}
          onUpdateTags={(tags) => patchMetadata({ tags })}
          onUpdateRel={(rel) => patchMetadata({ rel })}
          onClose={() => setPanel(false)}
        />
      )}
    </div>
  )
}
