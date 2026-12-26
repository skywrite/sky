import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReviewDetails } from '#lib/involvement/owner.ts'
import { ask } from './api.ts'

export function useReviewDetails(url: string, registration: string) {
  const [details, setDetails] = useState<ReviewDetails>()
  const [error, setError] = useState('')
  const generation = useRef(0)
  const load = useCallback(async () => {
    const id = ++generation.current
    setError('')
    try {
      const result = await ask<ReviewDetails & { registration: string }>(url)
      if (result.registration !== registration) throw new Error('This agent has changed. Reopen Needs You.')
      if (id === generation.current) setDetails(result)
    } catch (e) {
      if (id === generation.current) setError(e instanceof Error ? e.message : 'Could not open this proposal.')
    }
  }, [url, registration])
  useEffect(() => {
    setDetails(undefined)
    void load()
    return () => {
      generation.current++
    }
  }, [load])

  // Only watch an open discussion. Keep the displayed diff, selection and any
  // unfinished owner feedback intact while the reviewer waits for the guest.
  const thread = details?.discussion
  const watching =
    !!thread &&
    details?.session?.destination.harness === 'codex' &&
    (!thread.final ||
      (thread.final.recommendation === 'ready' &&
        thread.application?.status !== 'verified' &&
        thread.application?.status !== 'failed'))
  const seen = details?.seen
  const problem = details?.discussion?.problem
  useEffect(() => {
    if (!watching) return
    let alive = true
    let busy = false
    async function check() {
      if (busy || document.hidden) return
      busy = true
      const id = generation.current
      try {
        const next = await ask<{ seen?: string; problem?: string; registration: string }>(url + '?discussion=1')
        if (!alive || id !== generation.current) return
        if (next.registration !== registration) throw new Error('This agent has changed. Reopen Needs You.')
        if (next.seen !== seen || next.problem !== problem) await load()
        else setError('')
      } catch (e) {
        if (alive && id === generation.current)
          setError(e instanceof Error ? e.message : 'Could not refresh the discussion.')
      } finally {
        busy = false
      }
    }
    const timer = window.setInterval(check, 3000)
    document.addEventListener('visibilitychange', check)
    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [watching, seen, problem, load, url, registration])
  return { details, error, load }
}
