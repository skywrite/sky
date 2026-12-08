import { useEffect, useRef, useState } from 'react'
import { Week } from '#universal/dates/nbdt/mod.ts'
import type { WeekSummaryView } from '../../../service/handler/week/summary.ts'
import { subscribeNotebookChanges } from '../lib/notebookChanges.ts'

export function useWeekSummary(week: string | null) {
  const [view, setView] = useState<WeekSummaryView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [tick, setTick] = useState(0)
  const requests = useRef<AbortController | null>(null)
  const api = `/week/_api/${week}/summary`

  useEffect(() => {
    if (!week) return
    const controller = new AbortController()
    requests.current = controller
    let timer: ReturnType<typeof setTimeout>
    let reading = false
    let reread = false
    const dates = new Set(Week.parse(week).days.map((day) => day.ymd))
    const read = async () => {
      if (controller.signal.aborted) return
      if (reading) {
        reread = true
        return
      }
      clearTimeout(timer)
      if (document.hidden) return
      reading = true
      reread = false
      let delay: number | null = 10_000
      try {
        const response = await fetch(api, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error(`Could not check the summary for week ${week}. Try refreshing.`)
        const next = (await response.json()) as WeekSummaryView
        if (!controller.signal.aborted) {
          setView(next)
          setReadError(null)
          if (next.running || next.path) setError(null)
          if (next.running) delay = 1500
          else if (next.path && !next.error) delay = null
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setReadError(error instanceof Error ? error.message : 'The service did not answer. Try refreshing.')
      } finally {
        reading = false
        if (reread) delay = 0
        if (!controller.signal.aborted && delay !== null) timer = setTimeout(() => void read(), delay)
      }
    }
    void read()
    const unsubscribe = subscribeNotebookChanges((notice) => {
      if (
        notice.type !== 'changed' ||
        !notice.paths ||
        (notice.paths.some((file) => file.endsWith('/summary.md')) &&
          (!notice.days || notice.days.some((date) => dates.has(date))))
      )
        void read()
    })
    return () => {
      controller.abort()
      unsubscribe()
      clearTimeout(timer)
    }
  }, [api, week, tick])

  const generate = async (allowMissing: boolean) => {
    const controller = requests.current
    if (!controller || submitting || view?.running) return
    setSubmitting(true)
    setError(null)
    try {
      const response = await fetch(api, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ allowMissing }),
        signal: controller.signal,
      })
      const body = (await response.json()) as WeekSummaryView | { error: string }
      if (!response.ok || !('week' in body))
        throw new Error(body.error ?? `Could not start the summary for week ${week}. Try again.`)
      if (!controller.signal.aborted) {
        setView(body)
        setTick((value) => value + 1)
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : 'The service did not answer. Try again.')
    } finally {
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return { view, error: readError ?? error, submitting, generate, refresh: () => setTick((value) => value + 1) }
}
