import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { SkyAppSummary } from '#lib/views/apps.ts'
import { AppCard } from '../apps/AppCard.tsx'
import { AppDetail } from '../apps/AppDetail.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { agentAppHref, agentHref } from './routes.ts'
import './AgentApps.css'

export interface AgentAppsProps {
  agent: AgentSummary
  selectedSlug: string | null
  ready: boolean
  navigate: (path: string, replace?: boolean) => void
}

export function AgentApps({ agent, selectedSlug, ready, navigate }: AgentAppsProps) {
  const [items, setItems] = useState<SkyAppSummary[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [detailTitle, setDetailTitle] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const label = selectedSlug ? (detailTitle ?? 'App') : 'Apps'
    document.title = ['sky', label, agent.name, 'Agents'].join(' · ')
  }, [selectedSlug, detailTitle, agent.name])

  useEffect(() => {
    if (selectedSlug) return
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(`/apps/_api?owner=${encodeURIComponent(agent.key)}`, {
          signal: controller.signal,
        })
        const json = (await response.json().catch(() => null)) as {
          items?: SkyAppSummary[]
          message?: string
          unavailable?: string[]
        } | null
        if (controller.signal.aborted) return
        if (!response.ok || !json?.items) throw new Error(json?.message || 'Could not load apps.')
        setItems(json.items)
        setLoadError(
          json.unavailable?.length && ready ? 'Sky couldn’t refresh these apps. Showing any saved copies.' : '',
        )
      } catch (err) {
        if (controller.signal.aborted) return
        setLoadError(err instanceof Error ? err.message : 'Could not load apps.')
      }
    }
    void load()
    return () => controller.abort()
  }, [agent.key, selectedSlug, ready, refresh])

  if (selectedSlug) {
    return (
      <AppDetail
        slug={selectedSlug}
        ownerKey={agent.key}
        ownerName={agent.name}
        backHref={agentAppHref(agent.key)}
        backLabel="All apps"
        chatHref={agentHref(agent.key)}
        navigate={navigate}
        onTitleChange={setDetailTitle}
      />
    )
  }

  return (
    <section className="sky-agent-apps" aria-label={`Apps by ${agent.name}`}>
      {!ready && (
        <p className="sky-agent-apps-offline" role="status">
          Sky can’t reach {agent.name}. Saved apps remain available. Live updates will resume when connected.
        </p>
      )}

      {loadError && (
        <div role="alert">
          {loadError}{' '}
          <Button variant="secondary" size="xs" onClick={() => setRefresh((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}

      {!items && !loadError && <p role="status">Loading apps…</p>}

      {items && items.length > 0 && (
        <div className="sky-app-grid">
          {items.map((app) => (
            <AppCard key={`${app.origin ?? 'kept'}:${app.slug}`} app={app} navigate={navigate} />
          ))}
        </div>
      )}

      {items && items.length === 0 && !loadError && ready && (
        <div className="sky-agent-apps-empty">
          <h2>No apps from {agent.name} yet</h2>
          <p>
            Ask {agent.name} in Chat to build a dashboard, tracker, or visual tool — or click{' '}
            <strong>Keep as App</strong> on any inline chart.
          </p>
          <a
            className="sky-agent-apps-cta"
            href={agentHref(agent.key)}
            onClick={(event) => inPlace(event, () => navigate(agentHref(agent.key)))}
          >
            Open Chat with {agent.name} →
          </a>
        </div>
      )}
    </section>
  )
}
