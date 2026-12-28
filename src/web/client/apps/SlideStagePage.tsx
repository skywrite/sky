import { Button } from '@mantine/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import { agentAppHref } from '../agents/routes.ts'
import { createDeckChannel, fetchServerDeckState, type SyncedDeckState } from '../views/deckSync.ts'
import type { DeckReport } from '../views/kit/context.ts'
import { ViewFrame } from '../views/ViewFrame.tsx'
import { appHref, presentationSessionKey, slidesHref } from './routes.ts'
import './SlideStagePage.css'

export interface SlideStagePageProps {
  slug: string
  ownerKey?: string
  isSlides?: boolean
  navigate: (path: string, replace?: boolean) => void
}

async function fetchSummary(url: string, signal: AbortSignal): Promise<SkyAppSummary | null> {
  const res = await fetch(url, { signal })
  if (res.status === 404) return null
  const json = (await res.json().catch(() => null)) as { app?: SkyAppSummary; message?: string } | null
  if (!res.ok) throw new Error(json?.message || 'Could not load presentation stage.')
  return json?.app ?? null
}

/**
 * Dedicated full-bleed audience stage window (`/apps/<slug>/stage` and `/agents/<key>/apps/<slug>/stage`).
 * Renders with zero Sky sidebar or browser navigation chrome so it can be launched via Chromium `--app=`
 * and shared cleanly on a projector, external display, or screen-share.
 */
export function SlideStagePage({ slug, ownerKey, isSlides = false, navigate }: SlideStagePageProps) {
  const sessionKey = presentationSessionKey(slug, ownerKey)
  const detailHref = ownerKey ? agentAppHref(ownerKey, slug) : isSlides ? slidesHref(slug) : appHref(slug)
  const [loaded, setLoaded] = useState<{ title: string; viewEndpoint: string } | null>(null)
  const [error, setError] = useState('')
  const [deckSync, setDeckSync] = useState<SyncedDeckState>({})
  const [stateLoaded, setStateLoaded] = useState(false)
  const channelRef = useRef<ReturnType<typeof createDeckChannel> | null>(null)

  useEffect(() => {
    document.title = loaded ? `sky · ${loaded.title} · Stage` : 'sky · Stage'
  }, [loaded])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    async function load() {
      try {
        if (ownerKey) {
          const agentUrl = `/apps/_api/agent/${encodeURIComponent(ownerKey)}/${encodeURIComponent(slug)}`
          const live = await fetchSummary(agentUrl, controller.signal).catch(() => null)
          if (controller.signal.aborted) return
          if (live) {
            setLoaded({ title: live.title, viewEndpoint: `${agentUrl}/view` })
            return
          }
        }
        const keptUrl = `/apps/_api/kept/${encodeURIComponent(slug)}`
        const kept = await fetchSummary(keptUrl, controller.signal)
        if (controller.signal.aborted) return
        if (kept) {
          setLoaded({ title: kept.title, viewEndpoint: `${keptUrl}/view` })
          return
        }
        setError('Presentation not found.')
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Could not load presentation.')
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [slug, ownerKey])

  const closeStage = useCallback(() => {
    channelRef.current?.post({ type: 'closed' }, { useBeacon: true })
    window.close()
    // If window.close() was ignored because this tab wasn't script-opened, return to the App detail page.
    setTimeout(() => {
      if (!window.closed) navigate(detailHref, true)
    }, 120)
  }, [detailHref, navigate])

  useEffect(() => {
    let active = true
    void fetchServerDeckState(sessionKey)
      .then((initial) => {
        if (!active || !initial) return
        setDeckSync((prev) => ({
          ...prev,
          ...initial,
          sharedState: { ...prev.sharedState, ...initial.sharedState },
        }))
      })
      .finally(() => {
        if (active) setStateLoaded(true)
      })

    const channel = createDeckChannel(sessionKey, (event) => {
      if (event.type === 'state' && event.state) {
        setDeckSync((prev) => ({
          index: event.state.index ?? prev.index,
          theme: event.state.theme ?? prev.theme,
          sharedState: { ...prev.sharedState, ...event.state.sharedState },
        }))
      } else if (event.type === 'close-stage') {
        window.close()
        setTimeout(() => {
          if (!window.closed) navigate(detailHref, true)
        }, 120)
      }
    })
    channelRef.current = channel
    channel.post({ type: 'hello' })

    const onBeforeUnload = () => {
      channel.post({ type: 'closed' }, { useBeacon: true })
    }
    window.addEventListener('beforeunload', onBeforeUnload)

    return () => {
      active = false
      window.removeEventListener('beforeunload', onBeforeUnload)
      channel.close()
      channelRef.current = null
    }
  }, [sessionKey, detailHref, navigate])

  const handleDeckChange = useCallback((report: DeckReport) => {
    if (!report.userAction) return
    setDeckSync((prev) => ({ ...prev, index: report.index, theme: report.theme }))
    channelRef.current?.post({
      type: 'state',
      state: { index: report.index, theme: report.theme },
    })
  }, [])

  const handleSharedStateChange = useCallback((key: string, value: unknown) => {
    setDeckSync((prev) => ({
      ...prev,
      sharedState: { ...prev.sharedState, [key]: value },
    }))
    channelRef.current?.post({
      type: 'state',
      state: { sharedState: { [key]: value } },
    })
  }, [])

  if (error) {
    return (
      <main className="sky-stage-error" role="alert">
        <p>{error}</p>
        <Button variant="secondary" size="sm" onClick={() => navigate(detailHref, true)}>
          {isSlides ? 'Back to Slides' : 'Back to App'}
        </Button>
      </main>
    )
  }

  if (!loaded || !stateLoaded) {
    return (
      <main className="sky-stage-loading" role="status">
        Opening presentation stage…
      </main>
    )
  }

  return (
    <main className="sky-stage-shell">
      <ViewFrame
        endpoint={loaded.viewEndpoint}
        title={loaded.title}
        renderMode="stage"
        deckSync={deckSync}
        onDeckChange={handleDeckChange}
        onSharedStateChange={handleSharedStateChange}
        onCloseStage={closeStage}
      />
    </main>
  )
}
