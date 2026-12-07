import { useCallback, useEffect, useRef, useState } from 'react'
import { madeApi } from './api.ts'
import type { MadeReport } from './items.ts'

const QUIET_MS = 10_000
/** While something is being made the list is read more often, so the finished thing lands soon. */
const MAKING_MS = 3_000

/**
 * What Sky has made, re-read while the page is in view. A failed re-read keeps the list on screen
 * and says so; the next one clears it.
 */
export function useMade(): { report: MadeReport | null; error: string; reload: () => Promise<void> } {
  const [report, setReport] = useState<MadeReport | null>(null)
  const [error, setError] = useState('')
  const sequence = useRef(0)

  const reload = useCallback(async () => {
    const current = ++sequence.current
    try {
      const next = await madeApi<MadeReport>('/list')
      if (current !== sequence.current) return
      setReport(next)
      setError('')
    } catch (problem) {
      if (current === sequence.current) setError((problem as Error).message)
    }
  }, [])

  const making = (report?.making.length ?? 0) > 0
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void reload()
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = setInterval(refresh, making ? MAKING_MS : QUIET_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      clearInterval(timer)
    }
  }, [reload, making])

  return { report, error, reload }
}
