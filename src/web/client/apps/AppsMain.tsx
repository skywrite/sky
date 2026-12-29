import { Button } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import { inPlace } from '../shell/inPlace.ts'
import { AppCard } from './AppCard.tsx'
import { AppDetail } from './AppDetail.tsx'
import { APPS_HREF, type AppRoute } from './routes.ts'
import './AppsMain.css'

export interface AppsMainProps {
  route: AppRoute
  navigate: (path: string, replace?: boolean) => void
}

export function AppsMain({ route, navigate }: AppsMainProps) {
  const [items, setItems] = useState<SkyAppSummary[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [ownerFilter, setOwnerFilter] = useState<string>('all')
  const [detailTitle, setDetailTitle] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (route.kind === 'shelf') {
      document.title = 'sky · Apps'
    } else {
      document.title = detailTitle ? `sky · ${detailTitle} · Apps` : 'sky · Apps'
    }
  }, [route.kind, detailTitle])

  useEffect(() => {
    if (route.kind !== 'shelf') return
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch('/apps/_api', { signal: controller.signal })
        const json = (await response.json().catch(() => null)) as {
          items?: SkyAppSummary[]
          message?: string
          unavailable?: string[]
        } | null
        if (controller.signal.aborted) return
        if (!response.ok || !json?.items) throw new Error(json?.message || 'Could not load apps.')
        setItems(json.items)
        setLoadError(
          json.unavailable?.length && !json.items.length
            ? 'Sky couldn’t check all agent apps. Reconnect and retry.'
            : '',
        )
      } catch (err) {
        if (controller.signal.aborted) return
        setLoadError(err instanceof Error ? err.message : 'Could not load apps.')
      }
    }
    void load()
    return () => controller.abort()
  }, [route.kind, refresh])

  const owners = useMemo(() => {
    if (!items) return []
    const map = new Map<string, string>()
    for (const item of items) {
      const key = item.ownerKey ?? '__sky__'
      const label = item.ownerName ?? 'Sky'
      if (!map.has(key)) map.set(key, label)
    }
    return [...map.entries()]
  }, [items])

  const visible = useMemo(() => {
    if (!items) return []
    if (ownerFilter === 'all') return items
    return items.filter((item) => (item.ownerKey ?? '__sky__') === ownerFilter)
  }, [items, ownerFilter])

  return (
    <main className="sky-main">
      <div className="sky-scroll sky-apps">
        <div className="sky-apps-inner">
          {route.kind === 'kept' ? (
            <AppDetail
              slug={route.slug}
              backHref={APPS_HREF}
              backLabel="All apps"
              navigate={navigate}
              onTitleChange={setDetailTitle}
            />
          ) : (
            <>
              <header className="sky-apps-head">
                <div>
                  <h1>Apps</h1>
                  <p>Living dashboards and interactive tools built by you and your agents.</p>
                </div>
                <Button variant="subtle" size="xs" onClick={() => setRefresh((n) => n + 1)}>
                  Refresh
                </Button>
              </header>

              {loadError && (
                <div className="sky-apps-error" role="alert">
                  <span>{loadError}</span>
                  <Button variant="secondary" size="xs" onClick={() => setRefresh((n) => n + 1)}>
                    Retry
                  </Button>
                </div>
              )}

              {!items && !loadError && <p role="status">Loading apps…</p>}

              {items && items.length > 0 && owners.length > 1 && (
                <div className="sky-apps-filters" role="group" aria-label="Filter apps by owner">
                  <button
                    type="button"
                    className="sky-apps-filter"
                    data-active={ownerFilter === 'all' || undefined}
                    onClick={() => setOwnerFilter('all')}
                  >
                    All ({items.length})
                  </button>
                  {owners.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className="sky-apps-filter"
                      data-active={ownerFilter === key || undefined}
                      onClick={() => setOwnerFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {items && items.length > 0 && (
                <div className="sky-app-grid">
                  {visible.map((app) => (
                    <AppCard
                      key={`${app.origin ?? 'kept'}:${app.ownerKey ?? 'sky'}:${app.slug}`}
                      app={app}
                      showOwner
                      navigate={navigate}
                    />
                  ))}
                </div>
              )}

              {items && items.length === 0 && !loadError && (
                <section className="sky-apps-empty">
                  <h2>No apps yet</h2>
                  <p>
                    Ask Sky or an agent to build a chart, projection, or tracker in Chat, then click{' '}
                    <strong>Keep as App</strong> — or ask an agent to maintain a living dashboard on its Apps tab.
                  </p>
                  <div className="sky-apps-empty-actions">
                    <Button
                      component="a"
                      variant="primary"
                      size="sm"
                      href="/agents"
                      onClick={(event) => inPlace(event, () => navigate('/agents'))}
                    >
                      Explore Agents
                    </Button>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  )
}
