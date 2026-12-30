import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { HostedApp } from '#lib/views/apps.ts'
import { RequestApp } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { agentAppHref, agentHref } from './routes.ts'
import './AgentApp.css'

type Connection = { app: HostedApp; frame?: string }
type Props = {
  agent: AgentSummary
  slug: string
  search: string
  navigate: (path: string) => void
}

/** A healthy frame owns the entire interaction, including data refresh and local navigation. */
export function AgentApp({ agent, slug, search, navigate }: Props) {
  const [connection, setConnection] = useState<Connection>()
  const [attempt, retry] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [missing, setMissing] = useState(false)
  const title = connection?.app.title ?? 'App'
  const shelf = agentAppHref(agent.key)
  const chat = agentHref(agent.key)
  const url = '/apps/_api/agent/' + encodeURIComponent(agent.key) + '/' + encodeURIComponent(slug)
  const target = RequestApp.safeParse({ slug, focus: new URLSearchParams(search).get('focus') ?? undefined })
  const fragment = target.success && target.data.focus ? '#focus=' + encodeURIComponent(target.data.focus) : ''

  useEffect(() => {
    document.title = ['sky', title, agent.name, 'Agents'].join(' · ')
  }, [title, agent.name])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let frame: string | undefined
    async function check() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
      try {
        const response = frame
          ? await fetch(frame.slice(0, -1), { method: 'HEAD', signal })
          : await fetch(url, { signal })
        if (controller.signal.aborted) return
        if (!frame && response.status === 404) {
          setConnection(undefined)
          setMissing(true)
          return
        }
        if (!response.ok) throw new Error()
        if (!frame) {
          const result: Connection = await response.json()
          if (controller.signal.aborted) return
          frame = result.frame
          setConnection(result)
          setUnavailable(false)
        }
      } catch {
        if (controller.signal.aborted) return
        frame = undefined
        setUnavailable(true)
        setConnection((previous) => previous && { app: previous.app })
      }
      if (!controller.signal.aborted) timer = setTimeout(check, frame ? 5000 : 2000)
    }
    setMissing(false)
    void check()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [url, attempt])

  const frame = connection?.frame
  return (
    <main className="sky-main sky-agent-app">
      <header>
        <a className="sky-app-back" href={shelf} onClick={(event) => inPlace(event, () => navigate(shelf))}>
          ‹ {agent.name} · Apps
        </a>
        <h1 title={title}>{title}</h1>
        <a href={chat} onClick={(event) => inPlace(event, () => navigate(chat))}>
          Chat
        </a>
        <Button variant="subtle" size="xs" onClick={() => retry((n) => n + 1)}>
          {frame ? 'Refresh' : 'Retry'}
        </Button>
      </header>
      {frame ? (
        <iframe
          className="sky-hosted-app"
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={frame + fragment}
        />
      ) : (
        <p role="status">
          {missing
            ? agent.name + ' no longer lists this app. Open Apps to see the current list.'
            : unavailable || connection?.app.server === 'offline'
              ? 'Sky can’t reach this app. Check that ' +
                agent.name +
                ' is running. It will reconnect here when available.'
              : connection
                ? 'The app is starting. It will open here when ready.'
                : 'Opening app…'}
        </p>
      )}
    </main>
  )
}
