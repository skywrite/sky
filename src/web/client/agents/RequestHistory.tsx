import { useEffect, useState } from 'react'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { AgentRequestHistory } from '../../../service/handler/needsYou/types.ts'
import { ask } from '../needsYou/api.ts'
import { Quiet } from '../needsYou/Quiet.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { agentSettingsHref } from './routes.ts'

const outcomes = { resolved: 'Resolved', withdrawn: 'Withdrawn', revised: 'Revised', consolidated: 'Merged' }
const timestamp = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' })

export function RequestHistory({
  agent,
  refresh,
  navigate,
}: {
  agent: AgentSummary
  refresh: string
  navigate: (path: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<AgentRequestHistory>()
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState(0)
  const { key, registration, status } = agent
  const software = agentSettingsHref(key, 'software')
  useEffect(() => {
    if (!open) return
    let current = true
    setFailure('')
    void ask<AgentRequestHistory>('/needs-you/_api/agent-history?' + new URLSearchParams({ key, registration })).then(
      (result) => {
        if (current) setHistory(result)
      },
      (error: Error) => {
        if (current) setFailure(error.message)
      },
    )
    return () => {
      current = false
    }
  }, [key, registration, status, refresh, retry, open])

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Request History</summary>
      {open && (
        <>
          {!history && !failure && <p role="status">Loading request history…</p>}
          {(failure || !!history?.unavailable.length) && (
            <p role="alert">
              {failure || 'Sky couldn’t load history from ' + history?.unavailable.join(', ') + '.'}{' '}
              <Quiet small onClick={() => setRetry((n) => n + 1)}>
                Try again
              </Quiet>
            </p>
          )}
          {history?.needsUpdate && (
            <p>
              To see past requests from Work, update {agent.name} in{' '}
              <a href={software} onClick={(event) => inPlace(event, () => navigate(software))}>
                Software &amp; Updates
              </a>
              .
            </p>
          )}
          {history && !history.needsUpdate && !history.items.length && !history.unavailable.length && (
            <p>No past requests to show yet.</p>
          )}
          {history?.items.map(({ outcome, title, reason, at, source, href }, i) => (
            <article key={[source, at, i].join('-')} className="sky-request-receipt">
              <div>
                {outcomes[outcome]} · {source} · {timestamp.format(at)}
              </div>
              {href ? (
                <a href={href} onClick={(event) => inPlace(event, () => navigate(href))}>
                  {title}
                </a>
              ) : (
                <strong>{title}</strong>
              )}
              <p>{reason}</p>
            </article>
          ))}
        </>
      )}
    </details>
  )
}
