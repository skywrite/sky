import { useCallback, useEffect, useRef, useState } from 'react'
import type { SettleWay, WaitingReport, WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { ask } from '../needsYou/api.ts'

const EVERY_MS = 60_000
/** Away from the page only its count is on screen, and the list changes by the hour. */
const COUNT_MS = 5 * 60_000
/** While Sky is reading, new rows arrive every minute or so. */
const SOON_MS = 5_000

export interface WaitingOn {
  report: WaitingReport | null
  /** Sky answered with an error, or not at all, and nothing is known yet */
  unread: boolean
  reload: () => Promise<void>
  check: () => Promise<void>
  settle: (row: WaitingRow, how: SettleWay) => Promise<void>
  bringBack: (id: string) => Promise<void>
}

const inView = () => document.visibilityState === 'visible'

/** What others owe the owner, for the sidebar's count and for the page. Asked only while the tab is in view. */
export function useWaitingOn(enabled: boolean, onPage: boolean): WaitingOn {
  const [report, setReport] = useState<WaitingReport | null>(null)
  const [unread, setUnread] = useState(false)
  // An answer that set out before a change must not replace what the change led to.
  const turn = useRef(0)
  const changing = useRef(0)

  const load = useCallback(async (query = '') => {
    if (changing.current) return
    const mine = ++turn.current
    try {
      const next = await ask<WaitingReport>(`/waiting-on/_api/report${query}`)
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
      setReport(await ask<WaitingReport>(`/waiting-on/_api${path}`, body))
      setUnread(false)
    } finally {
      changing.current--
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    const refresh = () => {
      if (inView()) void load(onPage ? '?look=1' : '')
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    const timer = setInterval(refresh, onPage ? EVERY_MS : COUNT_MS)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      clearInterval(timer)
    }
  }, [enabled, onPage, load])
  const soon = enabled && onPage && Boolean(report?.looking)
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
    settle: useCallback(({ id, version }, how) => change('/settle', { id, version, how }), [change]),
    bringBack: useCallback((id) => change('/back', { id }), [change]),
  }
}
