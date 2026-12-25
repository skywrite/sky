import { useCallback, useEffect, useRef, useState } from 'react'
import type { WizardAnswers } from '#lib/decisionWizard/answers.ts'
import type { WizardSaved, WizardView } from '#lib/decisionWizard/session.ts'
import { FutureRequestError, futureRequest } from '../request.ts'
import { type Draft, remember, resumeRun, trackWrite } from './draft.ts'

type Conflict = 'changed' | 'gone'
type Action = 'follow-up' | 'progress' | 'work' | 'dismiss' | 'retry' | 'add' | 'drop' | 'reword'

/** Keep the current draft on screen until the service acknowledges a transition. */
export function useRun(id: string) {
  const url = `/decisions/wizard/${id}`
  const [run, setRun] = useState<WizardView | null>(null)
  const [unsaved, setUnsaved] = useState(false)
  const [error, setError] = useState('')
  const [problem, setProblem] = useState('')
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const sequence = useRef(0)
  const revision = useRef<number | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const dirty = useRef<Draft | undefined>(undefined)
  const writing = useRef<string | undefined>(undefined)
  const leave = useRef<(() => void) | undefined>(undefined)

  const refresh = useCallback(
    async (discard = false) => {
      const at = ++sequence.current
      try {
        const { run: next, draft, conflict, problem } = await resumeRun(url, discard)
        if (at !== sequence.current) return
        revision.current = conflict ? null : next.revision
        dirty.current = draft
        setUnsaved(!!draft)
        setRun(draft ? { ...next, answers: draft.answers, step: draft.step } : next)
        setError('')
        setProblem(problem ?? '')
        setConflict(conflict ? 'changed' : null)
        return true
      } catch (failure) {
        if (at !== sequence.current) return
        setError((failure as Error).message)
        if (failure instanceof FutureRequestError && failure.status === 404) setConflict('gone')
      }
    },
    [url],
  )
  useEffect(() => {
    void refresh()
    const savePending = () => {
      if (dirty.current) remember(url, dirty.current)
      leave.current?.()
    }
    const hidden = () => {
      if (document.hidden) savePending()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', savePending)
    return () => {
      sequence.current++
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', savePending)
      savePending()
    }
  }, [refresh, url])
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
    leave.current = undefined
    const draft = action === 'progress' ? dirty.current : undefined
    const write = queue.current.then(async () => {
      sequence.current++
      if (revision.current === null) throw new Error('Review the latest decision before continuing.')
      try {
        writing.current = draft?.editId
        const next = await futureRequest<T>(
          `${url}/${action}`,
          { ...fields, editId: draft?.editId, revision: revision.current },
          action === 'progress',
        )
        if ('revision' in next) revision.current = next.revision
        else revision.current = null
        if (draft && dirty.current === draft) {
          dirty.current = undefined
          setUnsaved(false)
          remember(url)
        } else if (dirty.current && revision.current !== null) {
          dirty.current.revision = revision.current
          remember(url, dirty.current)
        }
        setProblem('')
        return next
      } catch (failure) {
        if (failure instanceof FutureRequestError && (failure.code === 'wizard_changed' || failure.status === 404)) {
          clearTimeout(pending.current)
          leave.current = undefined
          revision.current = null
          setConflict(failure.status === 404 ? 'gone' : 'changed')
        }
        if (dirty.current) remember(url, dirty.current)
        throw failure
      } finally {
        writing.current = undefined
      }
    })
    queue.current = write.catch(() => {})
    trackWrite(url, queue.current)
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
    sequence.current++
    setUnsaved(true)
    setRun({ ...run, answers })
    clearTimeout(pending.current)
    dirty.current = {
      answers,
      step,
      editId: crypto.randomUUID(),
      revision: revision.current,
      previous: writing.current,
    }
    const autosave = (now: boolean) => {
      void keep(answers, step, now).catch((failure: Error) => setProblem(failure.message))
    }
    leave.current = () => autosave(true)
    pending.current = setTimeout(() => autosave(false), 400)
  }
  return {
    run,
    unsaved,
    error,
    problem,
    setProblem,
    conflict,
    refresh: () => refresh(true),
    // A background investigation can finish while this page is still open.
    refreshIfIdle: () => {
      if (!dirty.current && !waiting && !conflict) void refresh()
    },
    edit,
    act,
    flush: async (step: string) => {
      if (run) await keep(run.answers, step, true)
    },
    save: (kind: 'save' | 'open') => send<WizardSaved>(kind),
    discard: () => send<{ discarded: true }>('discard'),
  }
}
