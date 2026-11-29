import { useCallback, useEffect, useRef, useState } from 'react'
import type { JournalView } from '#lib/journal/types.ts'

export async function journalRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    `/journal/_api/${path}`,
    body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined,
  )
  const value = (await response.json()) as T & { message?: string }
  if (!response.ok) throw new Error(value.message ?? 'Could not open your journal. Try again.')
  return value
}

export function useJournal(day: string | null) {
  const [view, setView] = useState<JournalView | null>(null)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const reload = useCallback(async () => {
    if (!day) return
    const request = ++revision.current
    try {
      const next = await journalRequest<JournalView>(day)
      if (request === revision.current) {
        setView(next)
        setError('')
      }
    } catch (cause) {
      if (request === revision.current)
        setError(cause instanceof Error ? cause.message : 'Could not load your journal.')
    }
  }, [day])
  useEffect(() => {
    setView(null)
    setError('')
    void reload()
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload()
    }, 2500)
    return () => {
      revision.current++
      window.clearInterval(timer)
    }
  }, [reload])
  return { view, error, reload }
}
