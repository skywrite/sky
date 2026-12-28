import { Badge, Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ViewFrame } from '../views/ViewFrame.tsx'
import { formatAppUpdated } from './routes.ts'
import './AppDetail.css'

export interface AppDetailProps {
  slug: string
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
  ownerKey,
  ownerName,
  backHref,
  backLabel,
  chatHref,
  navigate,
  onTitleChange,
}: AppDetailProps) {
  const [loaded, setLoaded] = useState<LoadedApp | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [removing, setRemoving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setLoaded(null)
    setConfirmTrash(false)

    async function load() {
      try {
        if (ownerKey) {
          const agentUrl = `/apps/_api/agent/${encodeURIComponent(ownerKey)}/${encodeURIComponent(slug)}`
          const live = await fetchAppSummary(agentUrl, controller.signal).catch(() => null)
          if (controller.signal.aborted) return
          if (live) {
            setLoaded({ summary: live, viewEndpoint: `${agentUrl}/view` })
            onTitleChange?.(live.title)
            setLoading(false)
            return
          }
        }
        const keptUrl = `/apps/_api/kept/${encodeURIComponent(slug)}`
        const kept = await fetchAppSummary(keptUrl, controller.signal)
        if (controller.signal.aborted) return
        if (kept) {
          setLoaded({ summary: kept, viewEndpoint: `${keptUrl}/view` })
          onTitleChange?.(kept.title)
          setLoading(false)
          return
        }
        setError('This App could not be found. It may have been moved to Trash or belongs to a stopped agent.')
        onTitleChange?.(null)
      } catch (err) {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not load this App.')
        onTitleChange?.(null)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    void load()
    return () => controller.abort()
  }, [slug, ownerKey, refreshTick, onTitleChange])

  async function moveToTrash() {
    if (removing || !loaded || loaded.summary.origin !== 'kept') return
    setRemoving(true)
    setError('')
    try {
      const response = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}`, { method: 'DELETE' })
      if (!response.ok) {
        const json = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(json?.message || 'Could not move this App to Trash.')
      }
      navigate(backHref, true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move this App to Trash.')
      setRemoving(false)
    }
  }

  const isLive = loaded?.summary.origin === 'agent'

  return (
    <section className="sky-app-detail" aria-label={loaded?.summary.title ?? 'App'}>
      <a className="sky-app-back" href={backHref} onClick={(event) => inPlace(event, () => navigate(backHref))}>
        ‹ {backLabel}
      </a>

      {loading && <p role="status">Opening app…</p>}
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
                <Badge variant="light" color={isLive ? 'teal' : 'gray'} size="sm">
                  {isLive ? 'Living App' : 'Kept from Chat'}
                </Badge>
                {(ownerName || loaded.summary.ownerName) && <span>{ownerName ?? loaded.summary.ownerName}</span>}
                <span>·</span>
                <span>{formatAppUpdated(loaded.summary.updatedAt)}</span>
              </div>
              <h1>{loaded.summary.title}</h1>
              {loaded.summary.summary && <p className="sky-app-detail-summary">{loaded.summary.summary}</p>}
            </div>

            <div className="sky-app-detail-actions">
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
          </header>

          <div className="sky-app-detail-stage">
            <ViewFrame
              key={`${loaded.viewEndpoint}:${refreshTick}`}
              endpoint={loaded.viewEndpoint}
              title={loaded.summary.title}
            />
          </div>
        </>
      )}
    </section>
  )
}
