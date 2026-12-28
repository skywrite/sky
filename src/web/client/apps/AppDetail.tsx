import { Badge, Button, useComputedColorScheme } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import { inPlace } from '../shell/inPlace.ts'
import { openChromelessStage, popOutDeck, triggerBlobDownload } from '../views/deckSync.ts'
import type { DeckReport, DeckTheme } from '../views/kit/context.ts'
import { AppStage } from './AppStage.tsx'
import { PresenterConsole } from './PresenterConsole.tsx'
import { formatAppUpdated, presentationSessionKey } from './routes.ts'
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
  summary: SkyAppSummary
  viewEndpoint: string
  pdfEndpoint: string
}

async function fetchAppSummary(url: string, signal: AbortSignal): Promise<SkyAppSummary | null> {
  const response = await fetch(url, { signal })
  if (response.status === 404) return null
  const json = (await response.json().catch(() => null)) as { app?: SkyAppSummary; message?: string } | null
  if (!response.ok) throw new Error(json?.message || 'Could not load this App.')
  return json?.app ?? null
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
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [deckInfo, setDeckInfo] = useState<DeckReport | null>(null)
  const [sharedState, setSharedState] = useState<Record<string, unknown>>({})
  const [presenting, setPresenting] = useState(false)
  const [poppingOut, setPoppingOut] = useState(false)
  const [stageStatus, setStageStatus] = useState('Stage window live')
  const [exportingPdf, setExportingPdf] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setActionError('')
    setLoaded(null)
    setConfirmTrash(false)
    setDeckInfo(null)
    setSharedState({})
    setPresenting(false)

    async function load() {
      try {
        if (ownerKey) {
          const agentUrl = `/apps/_api/agent/${encodeURIComponent(ownerKey)}/${encodeURIComponent(slug)}`
          const live = await fetchAppSummary(agentUrl, controller.signal).catch(() => null)
          if (controller.signal.aborted) return
          if (live) {
            setLoaded({ summary: live, viewEndpoint: `${agentUrl}/view`, pdfEndpoint: `${agentUrl}/pdf` })
            onTitleChange?.(live.title)
            setLoading(false)
            return
          }
        }
        const keptUrl = `/apps/_api/kept/${encodeURIComponent(slug)}`
        const kept = await fetchAppSummary(keptUrl, controller.signal)
        if (controller.signal.aborted) return
        if (kept) {
          setLoaded({ summary: kept, viewEndpoint: `${keptUrl}/view`, pdfEndpoint: `${keptUrl}/pdf` })
          onTitleChange?.(kept.title)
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
    await fetch(`/apps/_api/present/${encodeURIComponent(sessionKey)}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'state',
        state: { index: deckInfo.index, theme: deckInfo.theme, sharedState },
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
      const result = await popOutDeck({
        slug,
        ownerKey: sessionOwner,
        ...(isSlides && !sessionOwner ? { kind: 'slides' as const } : {}),
        state: { index: deckInfo.index, theme: deckInfo.theme, sharedState },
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

  const isLive = loaded?.summary.origin === 'agent'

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
                <Badge variant="light" color={isLive ? 'teal' : isSlides ? 'yellow' : 'gray'} size="sm">
                  {isLive ? 'Living App' : isSlides ? 'Sky Slides' : 'Kept from Chat'}
                </Badge>
                {deckInfo && (
                  <Badge variant="light" color="blue" size="sm">
                    {deckInfo.slideCount} {deckInfo.slideCount === 1 ? 'slide' : 'slides'}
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
                {loaded.summary.origin === 'kept' &&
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

          {actionError && (
            <p className="sky-inline-view-error" role="alert">
              {actionError}
            </p>
          )}

          {presenting && deckInfo ? (
            <PresenterConsole
              title={loaded.summary.title}
              sessionKey={sessionKey}
              viewEndpoint={loaded.viewEndpoint}
              initialDeck={deckInfo}
              initialSharedState={sharedState}
              stageStatus={stageStatus}
              exportingPdf={exportingPdf}
              onReopenStage={() => void launchStageWindow()}
              onExportPdf={(t, s) => void handleExportPdf(t, s)}
              onEnd={() => setPresenting(false)}
            />
          ) : (
            <AppStage
              key={`${loaded.viewEndpoint}:${refreshTick}`}
              endpoint={loaded.viewEndpoint}
              title={loaded.summary.title}
              ownerName={isLive ? (ownerName ?? loaded.summary.ownerName ?? ownerKey) : undefined}
              onDeckChange={setDeckInfo}
              onSharedStateChange={handleSharedStateChange}
            />
          )}
        </>
      )}
    </section>
  )
}
