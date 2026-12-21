import { useCallback, useEffect, useRef, useState } from 'react'
import type { WizardView } from '#lib/decisionWizard/session.ts'
import { futureRequest } from '../request.ts'

/** One run of the decision wizard, read again while Sky is thinking so the page follows it. */
export function useRun(id: string) {
  const [run, setRun] = useState<WizardView | null>(null)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const refresh = useCallback(async () => {
    const at = ++sequence.current
    try {
      const next = await futureRequest<WizardView>(`/decisions/wizard/${id}`)
      if (at !== sequence.current) return
      setRun(next)
      setError('')
    } catch (problem) {
      if (at === sequence.current) setError((problem as Error).message)
    }
  }, [id])
  useEffect(() => {
    setRun(null)
    void refresh()
  }, [refresh])
  const waiting =
    run?.status === 'thinking' || Boolean((run?.adding && !run.adding.error) || (run?.work && !run.work.error))
  useEffect(() => {
    if (!waiting) return
    // A slow poll must finish before another one can supersede its response.
    let polling = false
    const check = async () => {
      if (polling) return
      polling = true
      try {
        await refresh()
      } finally {
        polling = false
      }
    }
    const resume = () => {
      if (!document.hidden) void check()
    }
    const timer = setInterval(() => void check(), 2000)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [waiting, refresh])
  /** A change made on the server; the run it answers with replaces what the page holds. */
  const act = useCallback(
    async (url: string, body: unknown = {}) => {
      sequence.current++
      const next = await futureRequest<WizardView>(`/decisions/wizard/${id}${url}`, body)
      setRun(next)
      return next
    },
    [id],
  )
  return { run, error, refresh, act }
}
