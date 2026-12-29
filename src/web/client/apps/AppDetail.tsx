import { Badge, Button, useComputedColorScheme } from '@mantine/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import type { DeckEdits } from '#lib/views/deckEdits.ts'
import type { AppMediaAsset } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { openChromelessStage, popOutDeck, triggerBlobDownload } from '../views/deckSync.ts'
import type { DeckReport, DeckTheme } from '../views/kit/context.ts'
import { AppStage } from './AppStage.tsx'
import { PresenterConsole } from './PresenterConsole.tsx'
import { appStatus, formatAppUpdated, presentationSessionKey } from './routes.ts'
import { SlideEditorPanel } from './SlideEditorPanel.tsx'
import { ViewTweakBar } from './ViewTweakBar.tsx'
import './AppDetail.css'

export interface AppDetailProps {
  slug: string
  mode?: 'app' | 'slides'
  ownerKey?: string
  ownerName?: string
  backHref: string
  backLabel: string
  chatHref?: string
  navigate: (path: string, replace?: boolean) => void
  onTitleChange?: (title: string | null) => void
}

interface LoadedApp {
  frame?: string
  summary: SkyAppSummary
  viewEndpoint: string
  pdfEndpoint: string
  deckEdits: DeckEdits | null
  media: AppMediaAsset[]
  canUndoTweak: boolean
}

interface AppSummaryPayload {
  frame?: string
  app?: SkyAppSummary
  deckEdits?: DeckEdits | null
  media?: AppMediaAsset[]
  canUndoTweak?: boolean
  message?: string
}

async function fetchAppSummary(url: string, signal: AbortSignal): Promise<AppSummaryPayload | null> {
  const response = await fetch(url, { signal })
  if (response.status === 404) return null
  const json = (await response.json().catch(() => null)) as AppSummaryPayload | null
  if (!response.ok) throw new Error(json?.message || 'Could not load this App.')
  return json?.app ? json : null
}

/** Map interactive index (which includes hidden slides) to visible Stage/Presenter index. */
function visibleSlideIndex(deckInfo: DeckReport): number {
  let visible = 0
  let target = 0
  for (let i = 0; i < deckInfo.slides.length; i++) {
    const s = deckInfo.slides[i]!
    if (i === deckInfo.index) {
      target = visible
      if (!s.hidden) return visible
    }
    if (!s.hidden) visible++
  }
  return Math.max(0, Math.min(Math.max(0, visible - 1), target))
}

export function AppDetail({
  slug,
  mode = 'app',
  ownerKey,
  ownerName,
  backHref,
  backLabel,
  chatHref,
  navigate,
  onTitleChange,
}: AppDetailProps) {
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })
  const [loaded, setLoaded] = useState<LoadedApp | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [stageTick, setStageTick] = useState(0)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [deckInfo, setDeckInfo] = useState<DeckReport | null>(null)
  const [deckEdits, setDeckEdits] = useState<DeckEdits | null>(null)
  const [media, setMedia] = useState<AppMediaAsset[]>([])
  const [canUndoTweak, setCanUndoTweak] = useState(false)
  const [pinnedIndex, setPinnedIndex] = useState<number | undefined>(undefined)
  const [sharedState, setSharedState] = useState<Record<string, unknown>>({})
  const [presenting, setPresenting] = useState(false)
  const [poppingOut, setPoppingOut] = useState(false)
  const [stageStatus, setStageStatus] = useState('Stage window live')
  const [exportingPdf, setExportingPdf] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    onTitleChange?.(null)
    setLoading(true)
    setError('')
    setActionError('')
    setLoaded(null)
    setConfirmTrash(false)
    setDeckInfo(null)
    setDeckEdits(null)
    setMedia([])
    setCanUndoTweak(false)
    setPinnedIndex(undefined)
    setSharedState({})
    setPresenting(false)

    async function load() {
      try {
        if (ownerKey) {
          const agentUrl = `/apps/_api/agent/${encodeURIComponent(ownerKey)}/${encodeURIComponent(slug)}`
          const live = await fetchAppSummary(agentUrl, controller.signal).catch(() => null)
          if (controller.signal.aborted) return
          if (live?.app) {
            setLoaded({
              summary: live.app,
              frame: live.frame,
              viewEndpoint: `${agentUrl}/view`,
              pdfEndpoint: `${agentUrl}/pdf`,
              deckEdits: null,
              media: [],
              canUndoTweak: false,
            })
            onTitleChange?.(live.app.title)
            setLoading(false)
            return
          }
        }
        const keptUrl = `/apps/_api/kept/${encodeURIComponent(slug)}`
        const kept = await fetchAppSummary(keptUrl, controller.signal)
        if (controller.signal.aborted) return
        if (kept?.app && (!ownerKey || kept.app.ownerKey === ownerKey)) {
          const edits = kept.deckEdits ?? null
          const assets = kept.media ?? []
          setLoaded({
            summary: kept.app,
            viewEndpoint: `${keptUrl}/view`,
            pdfEndpoint: `${keptUrl}/pdf`,
            deckEdits: edits,
            media: assets,
            canUndoTweak: Boolean(kept.canUndoTweak),
          })
          setDeckEdits(edits)
          setMedia(assets)
          setCanUndoTweak(Boolean(kept.canUndoTweak))
          onTitleChange?.(kept.app.title)
          setLoading(false)
          return
        }
        setError(
          mode === 'slides'
            ? 'These slides could not be found. They may have been moved to Trash.'
            : 'This App could not be found. It may have been moved to Trash or belongs to a stopped agent.',
        )
        onTitleChange?.(null)
      } catch (err) {
        if (controller.signal.aborted) return
        setError(
          err instanceof Error
            ? err.message
            : mode === 'slides'
              ? 'Could not load these slides.'
              : 'Could not load this App.',
        )
        onTitleChange?.(null)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    void load()
    return () => controller.abort()
  }, [slug, mode, ownerKey, refreshTick, onTitleChange])

  // Never reload a healthy frame for a background check. The app owns its live data and UI state.
  useEffect(() => {
    if (!loaded?.summary.server) return
    const controller = new AbortController()
    const current = loaded
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
      try {
        if (current.frame) {
          const status = await fetch(current.frame.slice(0, -1), { method: 'HEAD', signal })
          if (!status.ok) throw new Error()
        } else {
          const live = await fetchAppSummary(current.viewEndpoint.replace(/\/view$/, ''), signal)
          if (
            live?.app?.server &&
            (live.frame || live.app.server !== current.summary.server) &&
            !controller.signal.aborted
          ) {
            setLoaded({ ...current, summary: live.app, frame: live.frame })
            onTitleChange?.(live.app.title)
            return
          }
        }
      } catch {
        if (current.frame && !controller.signal.aborted) {
          setLoaded({ ...current, frame: undefined, summary: { ...current.summary, server: 'offline', offline: true } })
          return
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 5000)
    }
    timer = setTimeout(check, current.frame ? 5000 : 2000)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [loaded, onTitleChange])

  const isSlides = mode === 'slides' || loaded?.summary.kind === 'slides'

  async function moveToTrash() {
    if (removing || !loaded || loaded.summary.origin !== 'kept') return
    setRemoving(true)
    setError('')
    try {
      const response = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}`, { method: 'DELETE' })
      if (!response.ok) {
        const json = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(
          json?.message || (isSlides ? 'Could not move these slides to Trash.' : 'Could not move this App to Trash.'),
        )
      }
      navigate(backHref, true)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isSlides
            ? 'Could not move these slides to Trash.'
            : 'Could not move this App to Trash.',
      )
      setRemoving(false)
    }
  }

  const sessionOwner = loaded?.summary.origin === 'agent' ? ownerKey : undefined
  const sessionKey = presentationSessionKey(slug, sessionOwner)

  const launchStageWindow = useCallback(async () => {
    setActionError('')
    const result = await openChromelessStage({
      slug,
      ownerKey: sessionOwner,
      ...(isSlides && !sessionOwner ? { kind: 'slides' as const } : {}),
    })
    if (result.ok) {
      setStageStatus(result.browser ? `Audience stage live (${result.browser})` : 'Audience stage live')
      return
    }
    const stagePath =
      result.stagePath ??
      (sessionOwner
        ? `/agents/${encodeURIComponent(sessionOwner)}/apps/${encodeURIComponent(slug)}/stage`
        : isSlides
          ? `/slides/${encodeURIComponent(slug)}/stage`
          : `/apps/${encodeURIComponent(slug)}/stage`)
    const popup = window.open(stagePath, `sky-stage:${sessionKey}`, 'popup,width=1280,height=740')
    if (popup) {
      setStageStatus('Audience popup live')
    } else {
      setStageStatus('Stage ready — open link if popup was blocked')
    }
  }, [slug, sessionOwner, sessionKey, isSlides])

  const startPresentation = async () => {
    if (!deckInfo) return
    const startIdx = visibleSlideIndex(deckInfo)
    await fetch(`/apps/_api/present/${encodeURIComponent(sessionKey)}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'state',
        state: { index: startIdx, theme: deckInfo.theme, sharedState },
      }),
    }).catch(() => {})
    setPresenting(true)
    void launchStageWindow()
  }

  const handlePopOut = async () => {
    if (!deckInfo || poppingOut) return
    setPoppingOut(true)
    setActionError('')
    try {
      const startIdx = visibleSlideIndex(deckInfo)
      const result = await popOutDeck({
        slug,
        ownerKey: sessionOwner,
        ...(isSlides && !sessionOwner ? { kind: 'slides' as const } : {}),
        state: { index: startIdx, theme: deckInfo.theme, sharedState },
      })
      if (!result.ok && result.error) setActionError(result.error)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not pop out deck.')
    } finally {
      setPoppingOut(false)
    }
  }

  const handleExportPdf = useCallback(
    async (themeOverride?: DeckTheme, stateOverride?: Record<string, unknown>) => {
      if (!loaded || exportingPdf) return
      setExportingPdf(true)
      setActionError('')
      try {
        const res = await fetch(loaded.pdfEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            theme: themeOverride ?? deckInfo?.theme,
            sharedState: stateOverride ?? sharedState,
            colorScheme,
          }),
        })
        if (!res.ok) {
          const json = (await res.json().catch(() => null)) as { message?: string } | null
          throw new Error(json?.message || 'Could not export PDF.')
        }
        const blob = await res.blob()
        triggerBlobDownload(`${slug}.pdf`, blob)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Could not export PDF.')
      } finally {
        setExportingPdf(false)
      }
    },
    [loaded, exportingPdf, deckInfo?.theme, sharedState, colorScheme, slug],
  )

  const handleSharedStateChange = useCallback((key: string, value: unknown) => {
    setSharedState((prev) => ({ ...prev, [key]: value }))
  }, [])

  const handleDeckChange = useCallback((report: DeckReport) => {
    setDeckInfo(report)
    if (report.userAction) setPinnedIndex(undefined)
  }, [])

  const handleDeckEditsChange = useCallback(
    async (next: DeckEdits | null, nextActiveIndex?: number) => {
      const res = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}/deck-edits`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deckEdits: next }),
      })
      const json = (await res.json().catch(() => null)) as {
        deckEdits?: DeckEdits | null
        updatedAt?: string
        message?: string
      } | null
      if (!res.ok) throw new Error(json?.message || 'Could not save slide edits.')
      setDeckEdits(json?.deckEdits ?? null)
      if (nextActiveIndex !== undefined) setPinnedIndex(nextActiveIndex)
      if (json?.updatedAt) {
        setLoaded((prev) => (prev ? { ...prev, summary: { ...prev.summary, updatedAt: json.updatedAt! } } : prev))
      }
    },
    [slug],
  )

  const handleTweak = useCallback(
    async (payload: {
      instruction: string
      slideIndex?: number
      sourceIndex?: number
      slideTitle?: string
      slideKicker?: string
    }): Promise<string> => {
      const res = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}/tweak`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = (await res.json().catch(() => null)) as {
        app?: SkyAppSummary
        summary?: string
        canUndoTweak?: boolean
        message?: string
      } | null
      if (!res.ok || !json?.app) throw new Error(json?.message || 'Could not apply tweak.')
      setLoaded((prev) => (prev ? { ...prev, summary: json.app!, canUndoTweak: Boolean(json.canUndoTweak) } : prev))
      setCanUndoTweak(Boolean(json.canUndoTweak))
      if (payload.slideIndex !== undefined) setPinnedIndex(payload.slideIndex)
      setStageTick((n) => n + 1)
      return json.summary ?? 'Updated.'
    },
    [slug],
  )

  const handleUndoTweak = useCallback(async () => {
    const res = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}/undo-tweak`, {
      method: 'POST',
    })
    const json = (await res.json().catch(() => null)) as {
      app?: SkyAppSummary
      canUndoTweak?: boolean
      message?: string
    } | null
    if (!res.ok || !json?.app) throw new Error(json?.message || 'Could not undo tweak.')
    setLoaded((prev) => (prev ? { ...prev, summary: json.app!, canUndoTweak: false } : prev))
    setCanUndoTweak(false)
    if (deckInfo) setPinnedIndex(deckInfo.index)
    setStageTick((n) => n + 1)
  }, [slug, deckInfo])

  const handleMediaChange = useCallback(
    (nextMedia: AppMediaAsset[], reloadFrame = false) => {
      setMedia(nextMedia)
      if (reloadFrame) {
        if (deckInfo) setPinnedIndex(deckInfo.index)
        setStageTick((n) => n + 1)
      }
    },
    [deckInfo],
  )

  const interactiveSync = useMemo(() => (pinnedIndex !== undefined ? { index: pinnedIndex } : undefined), [pinnedIndex])

  const presenterInitialDeck = useMemo(() => {
    if (!deckInfo) return null
    const visibleSlides = deckInfo.slides.filter((s) => !s.hidden)
    const slides = visibleSlides.length ? visibleSlides : deckInfo.slides
    return {
      ...deckInfo,
      index: visibleSlideIndex(deckInfo),
      slideCount: slides.length,
      slides,
    }
  }, [deckInfo])

  const isLive = loaded?.summary.origin === 'agent'
  const isKept = loaded?.summary.origin === 'kept'
  const hiddenCount = deckInfo ? deckInfo.slides.filter((s) => s.hidden).length : 0

  return (
    <section className="sky-app-detail" aria-label={loaded?.summary.title ?? (isSlides ? 'Slides' : 'App')}>
      <a className="sky-app-back" href={backHref} onClick={(event) => inPlace(event, () => navigate(backHref))}>
        ‹ {backLabel}
      </a>

      {loading && <p role="status">{isSlides ? 'Opening slides…' : 'Opening app…'}</p>}
      {error && (
        <div className="sky-app-detail-error" role="alert">
          <p>{error}</p>
          <Button variant="secondary" size="xs" onClick={() => setRefreshTick((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}

      {loaded && (
        <>
          <header className="sky-app-detail-head">
            <div className="sky-app-detail-heading">
              <div className="sky-app-detail-meta">
                <Badge
                  variant="light"
                  color={isLive && !loaded.summary.offline ? 'teal' : isSlides ? 'yellow' : 'gray'}
                  size="sm"
                >
                  {appStatus(loaded.summary)}
                </Badge>
                {loaded.summary.liveData && !loaded.summary.offline && (
                  <Badge variant="light" color="green" size="sm">
                    Live data
                  </Badge>
                )}
                {deckInfo && (
                  <Badge variant="light" color="blue" size="sm">
                    {deckInfo.slideCount} {deckInfo.slideCount === 1 ? 'slide' : 'slides'}
                    {hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ''}
                  </Badge>
                )}
                {(ownerName || loaded.summary.ownerName) && <span>{ownerName ?? loaded.summary.ownerName}</span>}
                <span>·</span>
                <span>{formatAppUpdated(loaded.summary.updatedAt)}</span>
              </div>
              <h1>{loaded.summary.title}</h1>
              {loaded.summary.summary && <p className="sky-app-detail-summary">{loaded.summary.summary}</p>}
            </div>

            {!presenting && (
              <div className="sky-app-detail-actions">
                {deckInfo && (
                  <>
                    <Button variant="primary" size="xs" onClick={() => void startPresentation()}>
                      Present
                    </Button>
                    <Button variant="secondary" size="xs" loading={poppingOut} onClick={() => void handlePopOut()}>
                      Pop out
                    </Button>
                    <Button variant="secondary" size="xs" loading={exportingPdf} onClick={() => void handleExportPdf()}>
                      Export PDF
                    </Button>
                  </>
                )}
                {chatHref && (
                  <Button
                    component="a"
                    variant="secondary"
                    size="xs"
                    href={chatHref}
                    onClick={(event) => inPlace(event, () => navigate(chatHref))}
                  >
                    Discuss in Chat
                  </Button>
                )}
                <Button variant="subtle" size="xs" onClick={() => setRefreshTick((n) => n + 1)}>
                  Refresh
                </Button>
                {isKept &&
                  (confirmTrash ? (
                    <>
                      <Button variant="subtle" size="xs" disabled={removing} onClick={() => setConfirmTrash(false)}>
                        Cancel
                      </Button>
                      <Button color="red" size="xs" loading={removing} onClick={() => void moveToTrash()}>
                        Confirm move to Trash
                      </Button>
                    </>
                  ) : (
                    <Button variant="subtle" color="red" size="xs" onClick={() => setConfirmTrash(true)}>
                      Move to Trash
                    </Button>
                  ))}
              </div>
            )}
          </header>

          {loaded.summary.offline && !loaded.summary.server && (
            <p role="status">
              Showing the saved app. Choices will sync when the agent reconnects. Refresh then to load workspace photos.
            </p>
          )}
          {actionError && (
            <p className="sky-inline-view-error" role="alert">
              {actionError}
            </p>
          )}

          {loaded.summary.server ? (
            loaded.frame ? (
              <iframe
                className="sky-hosted-app"
                title={loaded.summary.title}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                src={loaded.frame}
              />
            ) : (
              <div className="sky-app-detail-error" role="status">
                <p>
                  {loaded.summary.server === 'starting'
                    ? 'The app is starting. It will open here when ready.'
                    : `This app runs on ${ownerName ?? ownerKey}. It will reconnect here when the agent and app are online.`}
                </p>
                <Button variant="secondary" size="xs" onClick={() => setRefreshTick((n) => n + 1)}>
                  Retry
                </Button>
              </div>
            )
          ) : presenting && presenterInitialDeck ? (
            <PresenterConsole
              title={loaded.summary.title}
              sessionKey={sessionKey}
              viewEndpoint={loaded.viewEndpoint}
              initialDeck={presenterInitialDeck}
              initialSharedState={sharedState}
              stageStatus={stageStatus}
              exportingPdf={exportingPdf}
              onReopenStage={() => void launchStageWindow()}
              onExportPdf={(t, s) => void handleExportPdf(t, s)}
              onEnd={() => setPresenting(false)}
            />
          ) : (
            <>
              <AppStage
                key={`${loaded.viewEndpoint}:${refreshTick}`}
                endpoint={loaded.viewEndpoint}
                reloadKey={stageTick}
                title={loaded.summary.title}
                ownerName={isLive ? (ownerName ?? loaded.summary.ownerName ?? ownerKey) : undefined}
                deckEdits={isKept ? deckEdits : undefined}
                deckSync={interactiveSync}
                onDeckChange={handleDeckChange}
                onSharedStateChange={handleSharedStateChange}
              />

              {isKept && deckInfo && (
                <SlideEditorPanel
                  slug={slug}
                  deckInfo={deckInfo}
                  deckEdits={deckEdits}
                  media={media}
                  canUndoTweak={canUndoTweak}
                  onDeckEditsChange={handleDeckEditsChange}
                  onTweak={handleTweak}
                  onUndoTweak={handleUndoTweak}
                  onMediaChange={handleMediaChange}
                />
              )}

              {isKept && !deckInfo && !isSlides && (
                <ViewTweakBar
                  title={loaded.summary.title}
                  canUndoTweak={canUndoTweak}
                  onTweak={(instruction) => handleTweak({ instruction })}
                  onUndoTweak={handleUndoTweak}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
