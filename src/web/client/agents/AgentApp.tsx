import { Button } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { HostedApp } from '#lib/views/apps.ts'
import { RequestApp } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { portrait } from './pictures.ts'
import { agentAppHref, agentHref } from './routes.ts'
import { useAppPayments } from './useAppPayments.ts'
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
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame: string | undefined
    let checking = false
    let visible = !document.hidden
    const pulse = (path: string, signal: AbortSignal, keepalive = false) =>
      fetch(path.slice(0, -1), { method: 'HEAD', headers: { 'X-Sky-App-Viewing': '1' }, signal, keepalive })

    async function check() {
      if (checking || !visible || controller.signal.aborted) return
      checking = true
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
      try {
        if (frame) {
          if (!(await pulse(frame, signal)).ok) throw new Error()
        } else {
          const response = await fetch(url, { signal })
          if (controller.signal.aborted) return
          if (response.status === 404) {
            setConnection(undefined)
            setMissing(true)
            return
          }
          if (!response.ok) throw new Error()
          const result: Connection = await response.json()
          if (controller.signal.aborted || !visible) return
          // Protect both services and this server generation before opening the frame.
          if (result.frame && !(await pulse(result.frame, signal)).ok) throw new Error()
          if (controller.signal.aborted) return
          frame = result.frame
          setConnection(result)
          setMissing(false)
          setUnavailable(false)
        }
      } catch {
        if (controller.signal.aborted) return
        frame = undefined
        setUnavailable(true)
        setConnection((previous) => previous && { app: previous.app })
      } finally {
        checking = false
      }
      if (!controller.signal.aborted && visible) timer = setTimeout(check, frame ? 5000 : 2000)
    }
    function leave() {
      clearTimeout(timer)
      if (visible && frame) {
        // Start the full grace period here. A crashed tab simply stops renewing it.
        void pulse(frame, AbortSignal.timeout(6000), true).catch(() => {})
      }
      visible = false
    }
    function visibility() {
      if (document.hidden) return leave()
      if (visible) return
      visible = true
      void check()
    }
    setMissing(false)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', visibility)
    void check()
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', visibility)
      leave()
    }
  }, [url, attempt])

  const frame = connection?.frame
  const iframe = useRef<HTMLIFrameElement>(null)
  useAppPayments(iframe, frame, slug, agent.registration, fragment, portrait(agent)?.src)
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
          ref={iframe}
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
