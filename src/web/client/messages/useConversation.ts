import { useEffect, useState } from 'react'
import type { ConversationView } from '../../../service/handler/explorer/conversation.ts'

const REFRESH_MS = 30_000
const INDEX_WAIT_MS = 2_000

/** Whether a view already holds the day at this address: the same thread, opened on another of its days. */
export function holdsDay(view: ConversationView | null, ymd: string, slug: string): boolean {
  return view?.days.some((day) => day.day === ymd && day.path.endsWith(`/${slug}.md`)) ?? false
}

interface Read {
  view: ConversationView | null
  /** The answer as it arrived: an unchanged answer redraws nothing */
  text: string
  missing: boolean
}

const NOTHING: Read = { view: null, text: '', missing: false }

/**
 * The conversation at a day and a slug: read once, then again when the
 * window comes back and every half minute, so a reply filed since shows up.
 * Turning to another day of the same thread keeps the page drawn while that
 * day's own answer is read.
 */
export function useConversation(ymd: string, slug: string): { view: ConversationView | null; missing: boolean } {
  const [read, setRead] = useState<Read>(NOTHING)
  useEffect(() => {
    let alive = true
    let retry: number | undefined
    setRead((was) => (holdsDay(was.view, ymd, slug) ? was : NOTHING))
    const ask = async () => {
      try {
        const response = await fetch(
          `/explorer/_api/conversation?day=${encodeURIComponent(ymd)}&slug=${encodeURIComponent(slug)}`,
        )
        if (!alive) return
        // A missing message is answered in words; a bare 404 is a service that has not loaded this route yet.
        const refusal =
          response.status === 404 ? ((await response.json().catch(() => null)) as { message?: string } | null) : null
        if (!alive) return
        if (refusal?.message) {
          setRead({ view: null, text: '', missing: true })
          return
        }
        if (!response.ok) {
          // The service is restarting, or the notebook's index is still being built: ask again shortly.
          retry = window.setTimeout(() => void ask(), INDEX_WAIT_MS)
          return
        }
        const text = await response.text()
        if (!alive) return
        // A service still on its old code answers this address with the app's page, not with JSON.
        const view = JSON.parse(text) as ConversationView
        setRead((was) => (was.text === text ? was : { view, text, missing: false }))
      } catch {
        // A dropped connection or an answer that is not the view: ask again shortly.
        if (alive) retry = window.setTimeout(() => void ask(), INDEX_WAIT_MS)
      }
    }
    void ask()
    const refresh = () => {
      if (!document.hidden) void ask()
    }
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, REFRESH_MS)
    return () => {
      alive = false
      window.clearTimeout(retry)
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [ymd, slug])
  return { view: read.view, missing: read.missing }
}
