import { useCallback, useEffect, useRef, useState } from 'react'
import type { WizardAnswers } from '#lib/decisionWizard/answers.ts'
import type { WizardSaved, WizardView } from '#lib/decisionWizard/session.ts'
import { FutureRequestError, futureRequest } from '../request.ts'

type Conflict = 'changed' | 'gone'
type Action = 'progress' | 'work' | 'dismiss' | 'retry' | 'add' | 'drop' | 'reword'

/** Keep the current draft on screen until the service acknowledges a transition. */
export function useRun(id: string) {
  const url = `/decisions/wizard/${id}`
  const [run, setRun] = useState<WizardView | null>(null)
  const [error, setError] = useState('')
  const [problem, setProblem] = useState('')
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const sequence = useRef(0)
  const revision = useRef<number | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const refresh = useCallback(async () => {
    const at = ++sequence.current
    try {
      const next = await futureRequest<WizardView>(url)
      if (at !== sequence.current) return
      revision.current = next.revision
      setRun(next)
      setError('')
      setProblem('')
      setConflict(null)
      return true
    } catch (failure) {
      if (at !== sequence.current) return
      setError((failure as Error).message)
      if (failure instanceof FutureRequestError && failure.status === 404) setConflict('gone')
    }
  }, [url])
  useEffect(() => {
    void refresh()
    return () => {
      sequence.current++
      clearTimeout(pending.current)
    }
  }, [refresh])
  const waiting =
    !conflict &&
    (run?.status === 'thinking' || Boolean((run?.adding && !run.adding.error) || (run?.work && !run.work.error)))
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

  // Take the revision when a write reaches the front of the queue. A stale response stops even
  // already queued actions, including a save following a flush. Only an explicit reload can resume.
  function send<T extends WizardView | WizardSaved | { discarded: true }>(action: string, fields: object = {}) {
    clearTimeout(pending.current)
    const write = queue.current.then(async () => {
      sequence.current++
      if (revision.current === null) throw new Error('Review the latest decision before continuing.')
      try {
        const next = await futureRequest<T>(`${url}/${action}`, { ...fields, revision: revision.current })
        if ('revision' in next) revision.current = next.revision
        else revision.current = null
        setProblem('')
        return next
      } catch (failure) {
        if (failure instanceof FutureRequestError && (failure.code === 'wizard_changed' || failure.status === 404)) {
          clearTimeout(pending.current)
          revision.current = null
          setConflict(failure.status === 404 ? 'gone' : 'changed')
        }
        throw failure
      }
    })
    queue.current = write.catch(() => {})
    return write
  }

  const act = async (action: Action, fields?: object) => {
    const next = await send<WizardView>(action, fields)
    setRun(next)
  }
  const keep = async (answers: WizardAnswers, step: string, now: boolean) => {
    const next = await send<WizardView>('progress', { answers, step, now })
    // An autosave may finish while the person is still typing.
    setRun((current) => (current?.answers === answers ? next : current))
  }
  const edit = (answers: WizardAnswers, step: string) => {
    if (!run || revision.current === null) return
    setRun({ ...run, answers })
    clearTimeout(pending.current)
    pending.current = setTimeout(() => {
      void keep(answers, step, false).catch((failure: Error) => setProblem(failure.message))
    }, 400)
  }
  return {
    run,
    error,
    problem,
    setProblem,
    conflict,
    refresh,
    edit,
    act,
    flush: async (step: string) => {
      if (run) await keep(run.answers, step, true)
    },
    save: (kind: 'save' | 'open') => send<WizardSaved>(kind),
    discard: () => send<{ discarded: true }>('discard'),
  }
}
