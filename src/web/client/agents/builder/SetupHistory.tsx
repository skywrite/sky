import { useEffect, useState } from 'react'
import type { SessionSummary } from '#lib/agents/builderSession.ts'
import { request } from '../request.ts'
import { savedDraftUrl, sessionUrl } from './draft.ts'
import './SetupHistory.css'

export function SetupHistory({ navigate }: { navigate: (path: string) => void }) {
  const [legacy] = useState(savedDraftUrl)
  const [history, setHistory] = useState<{ sessions: SessionSummary[]; unreadable: number }>()
  const [error, fail] = useState('')
  const [all, expand] = useState(false)
  const [retry, refresh] = useState(0)
  useEffect(() => {
    const onFocus = () => refresh((value) => value + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    void request<{ sessions: SessionSummary[]; unreadable: number }>('/builder/sessions', { signal: controller.signal })
      .then(setHistory)
      .catch(() => {
        if (!controller.signal.aborted) fail('Couldn’t load past agent setups.')
      })
    return () => controller.abort()
  }, [retry])
  if (!legacy && !history?.sessions.length && !history?.unreadable && !error) return null
  return (
    <section className="sky-setup-history" aria-label="Agent Setups">
      <h2>Agent Setups</h2>
      {legacy && (
        <button className="builder-link" onClick={() => navigate(legacy)}>
          Resume draft saved in this browser
        </button>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button className="builder-link" onClick={() => refresh(retry + 1)}>
            Retry
          </button>
        </p>
      )}
      {!!history?.unreadable && (
        <p role="alert">
          Sky couldn’t read {history.unreadable} saved setups. Check the setup files in your Sky data folder.
        </p>
      )}
      {history?.sessions.slice(0, all ? undefined : 3).map((s) => (
        <a
          key={s.id}
          href={sessionUrl(s.id, s.step)}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            navigate(event.currentTarget.getAttribute('href')!)
          }}
        >
          <span>
            <strong>{s.title}</strong>
            <small>{s.updated.slice(0, 16).replace('T', ' ')} UTC</small>
          </span>
          <span>{s.created ? 'Created ' + s.created : 'Resume'} ›</span>
        </a>
      ))}
      {history && history.sessions.length > 3 && (
        <button className="builder-link" onClick={() => expand(!all)}>
          {all ? 'Show less' : 'All setups (' + history.sessions.length + ')'}
        </button>
      )}
    </section>
  )
}
