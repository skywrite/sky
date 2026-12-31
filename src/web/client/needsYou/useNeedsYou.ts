import { useCallback, useEffect, useRef, useState } from 'react'
import { piecesOf } from '../../../service/handler/needsYou/pieces.ts'
import type { AsideReason, Need, NeedsYouReport } from '../../../service/handler/needsYou/types.ts'
import { ask } from './api.ts'

const EVERY_MS = 60_000
/** While Sky is looking or reading, new rows arrive within seconds. */
const SOON_MS = 3_000

export interface NeedsYou {
  report: NeedsYouReport | null
  /** Sky answered with an error, or not at all, and nothing is known yet */
  unread: boolean
  reload: () => Promise<void>
  check: () => Promise<void>
  setAside: (need: Need, how: AsideReason) => Promise<void>
  bringBack: (id: string) => Promise<void>
}

const inView = () => document.visibilityState === 'visible'

/**
 * What needs the owner, for the sidebar's count and for the page. Asked only while the tab is in view.
 * `look` is for the page itself: Sky goes through the conversations again when that was a while ago.
 */
export function useNeedsYou(enabled: boolean, look: boolean, onAgents = false): NeedsYou {
  const [report, setReport] = useState<NeedsYouReport | null>(null)
  const [unread, setUnread] = useState(false)
  // An answer that set out before a change must not replace what the change led to.
  const turn = useRef(0)
  const changing = useRef(0)

  const load = useCallback(async (query = '') => {
    if (changing.current) return
    const mine = ++turn.current
    try {
      const next = await ask<NeedsYouReport>(`/needs-you/_api/report${query}`)
      if (mine !== turn.current) return
      setReport(next)
      setUnread(false)
    } catch {
      if (mine === turn.current) setUnread(true)
    }
  }, [])

  const change = useCallback(async (path: string, body: unknown) => {
    changing.current++
    turn.current++
    try {
      setReport(await ask<NeedsYouReport>(`/needs-you/_api${path}`, body))
      setUnread(false)
    } finally {
      changing.current--
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    const refresh = () => {
      if (inView()) void load(look ? '?look=1' : '')
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    const timer = setInterval(refresh, onAgents || look ? 15_000 : EVERY_MS)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      clearInterval(timer)
    }
  }, [enabled, look, onAgents, load])
  const soon =
    enabled && Boolean(report?.reading || report?.looking || report?.items.some((row) => row.type === 'browser'))
  useEffect(() => {
    if (!soon) return
    const timer = setInterval(() => {
      if (inView()) void load()
    }, SOON_MS)
    return () => clearInterval(timer)
  }, [soon, load])

  return {
    report,
    unread: unread && !report,
    reload: useCallback(() => load(), [load]),
    check: useCallback(() => change('/check', {}), [change]),
    setAside: useCallback((need, how) => change('/aside', { id: need.id, seen: piecesOf(need), how }), [change]),
    bringBack: useCallback((id) => change('/back', { id }), [change]),
  }
}
