import { useEffect, useRef, useState } from 'react'
import type { CaptureResponse } from '#lib/workstreams/captureTypes.ts'
import type { DraftOpening, DraftSummary } from '../../../service/handler/workstreams/drafts.ts'
import {
  applyBrief,
  canReviewDraft,
  changeRequest,
  combinedReply,
  interviewRequest,
  manualBrief,
  projectInput,
  startDraft,
  type ProjectDraft,
} from './captureWizard.ts'
import { workstreamRequest } from './request.ts'

export type CaptureFlow = ReturnType<typeof useCaptureFlow>
export function useCaptureFlow({
  fresh,
  parentId,
  draftId,
  openProject,
  onClose,
  onCreate,
  busy,
}: {
  fresh?: ProjectDraft
  parentId?: string
  draftId: string
  openProject: (id: string) => void
  onClose: () => void
  onCreate: (input: unknown) => Promise<void>
  busy: boolean
}) {
  const [data, set] = useState(() => fresh ?? startDraft('', parentId, draftId))
  const [files, paste] = useState<File[]>([])
  const [recent, list] = useState<DraftSummary[]>([])
  const [loading, load] = useState(!fresh)
  const [error, fail] = useState('')
  const [issue, warn] = useState('')
  const [thinking, wait] = useState(false)
  const finishRequested = useRef(false)
  const [preparing, prepare] = useState(false)
  const [saving, save] = useState(false)
  const [locked, lock] = useState(false)
  const [started, markStarted] = useState(false)
  const revision = useRef(0)
  const sent = useRef('')
  const writing = useRef(Promise.resolve())
  const controller = useRef<AbortController | null>(null)
  const attempt = useRef<ReturnType<typeof projectInput> | null>(null)
  const pending = useRef(false)
  const content = !!(
    data.intent.trim() ||
    data.title.trim() ||
    data.outcome.trim() ||
    data.understanding.trim() ||
    data.missing.length ||
    data.documents.include.length ||
    data.documents.children?.length ||
    data.goals.length ||
    data.actions.length ||
    data.decisions.length ||
    data.team.length ||
    data.people.trim() ||
    data.documents.purpose
  )
  const disabled = busy || saving || locked || thinking || loading || preparing

  const checkpoint = (draft: ProjectDraft) => {
    markStarted(true)
    const serialized = JSON.stringify(draft)
    const job = writing.current.then(async () => {
      if (sent.current === serialized) return
      const result = await workstreamRequest<{ revision: number }>(
        '/drafts',
        'POST',
        {
          data: draft,
          revision: revision.current,
        },
        undefined,
        true,
      )
      sent.current = serialized
      revision.current = result.revision
      warn('')
    })
    writing.current = job.catch((e) => warn(e instanceof Error ? e.message : 'Could not save this draft. Try again.'))
    return job
  }
  // Back, sidebar navigation and closing a tab can happen before the typing debounce fires.
  const latest = useRef<ProjectDraft | null>(null)
  useEffect(() => {
    latest.current = content && !loading && !locked && !thinking && !saving ? data : null
    if (!latest.current) return
    const timer = window.setTimeout(() => {
      if (!pending.current) void checkpoint(data).catch(() => {})
    }, 450)
    return () => window.clearTimeout(timer)
  }, [data, content, loading, locked, thinking, saving])
  useEffect(() => {
    const flush = () => {
      if (latest.current && !pending.current) void checkpoint(latest.current).catch(() => {})
    }
    const hide = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', hide)
      flush()
    }
  }, [])
  const update = (changes: Partial<ProjectDraft>, edited = Object.keys(changes)) => {
    if (!disabled) set((d) => ({ ...d, ...changes, edited: [...new Set([...d.edited, ...edited])] }))
  }
  const cancel = () => {
    controller.current?.abort()
    controller.current = null
    wait(false)
  }
  const submit = async (finish = false, text?: string) => {
    const first = data.step === 'intro'
    const current = text === undefined ? data : { ...data, ...(first ? changeRequest(data, text) : { answer: text }) }
    if (controller.current || pending.current || disabled || files.length || !current.intent.trim()) return
    if (current.intent.length > 20000 || combinedReply(current).length > 10000) return
    if (!first && !finish && !combinedReply(current) && !current.documentsChanged) return
    finishRequested.current = finish
    fail('')
    if (finish && canReviewDraft(current)) {
      set({ ...current, step: 'review' })
      return
    }
    const job = new AbortController()
    controller.current = job
    const request = interviewRequest(current, finish)
    set(current)
    wait(true)
    void checkpoint(current).catch(() => {})
    try {
      const result = await workstreamRequest<CaptureResponse>('/capture', 'POST', request, job.signal)
      if (job.signal.aborted) return
      const next = applyBrief(current, request, result)
      set(next)
      void checkpoint(next).catch(() => {})
    } catch (e) {
      if (!job.signal.aborted)
        fail(e instanceof Error ? e.message : 'Could not prepare this project. Your words are still here.')
    } finally {
      if (controller.current === job) {
        wait(false)
        controller.current = null
      }
    }
  }
  useEffect(() => {
    const job = new AbortController()
    const loadRecent = () => {
      void workstreamRequest<DraftSummary[]>('/drafts', 'GET', undefined, job.signal)
        .then(list)
        .catch(() => {})
    }
    if (fresh) {
      if (fresh.intent) void submit()
      else loadRecent()
    } else {
      void workstreamRequest<DraftOpening>('/drafts/' + encodeURIComponent(draftId), 'GET', undefined, job.signal)
        .then((row) => {
          if (job.signal.aborted) return
          if ('projectId' in row) return openProject(row.projectId)
          if ('empty' in row) loadRecent()
          else {
            revision.current = row.revision
            sent.current = JSON.stringify(row.data)
            markStarted(true)
            set(row.data)
          }
          load(false)
        })
        .catch((e) => {
          if (!job.signal.aborted) fail(e.message)
        })
    }
    return () => {
      job.abort()
      controller.current?.abort()
      controller.current = null
    }
  }, [])
  const exit = async () => {
    if (pending.current || preparing) return
    cancel()
    if (!content || loading || locked) {
      onClose()
      return
    }
    pending.current = true
    save(true)
    try {
      await checkpoint(data)
      onClose()
    } catch {
      save(false)
    } finally {
      pending.current = false
    }
  }
  const discard = async (target: 'current' | DraftSummary) => {
    if (pending.current || preparing || loading || locked) return
    pending.current = true
    save(true)
    try {
      if (target === 'current') {
        cancel()
        // Stop navigation and pagehide from saving again. An in-flight write owns the next revision.
        latest.current = null
        await writing.current
      }
      const id = target === 'current' ? data.requestId : target.id
      const version = target === 'current' ? revision.current : target.revision
      await workstreamRequest('/drafts/' + encodeURIComponent(id) + '/discard', 'POST', { revision: version })
      if (target === 'current') {
        onClose()
        return
      }
      list((rows) => rows.filter((row) => row.id !== id))
    } finally {
      pending.current = false
      save(false)
    }
  }
  const create = async () => {
    if (
      busy ||
      preparing ||
      pending.current ||
      !data.title.trim() ||
      !data.outcome.trim() ||
      data.outcome.trim().length > 2400
    )
      return
    pending.current = true
    save(true)
    fail('')
    try {
      if (!attempt.current) {
        await checkpoint(data)
        attempt.current = projectInput(data)
        lock(true)
      }
      await onCreate(attempt.current)
    } catch (e) {
      if (attempt.current)
        fail(
          (e instanceof Error ? e.message : 'Could not confirm creation.') +
            ' Retry to finish saving the same project.',
        )
    } finally {
      pending.current = false
      save(false)
    }
  }
  function revise(index: number) {
    const answer = data.answers[index]
    if (disabled || !answer || !data.response) return
    fail('')
    set({
      ...data,
      ...changeRequest(data, data.intent),
      step: 'conversation',
      answer: answer.answer,
      answers: data.answers.slice(0, index),
      response: {
        ...data.response,
        sources: [],
        understanding: '',
        reply: answer.reply,
        question: { field: answer.field, prompt: answer.question, choices: [] },
      },
    })
  }
  const manual = () => {
    fail('')
    set(manualBrief(data))
  }
  return {
    data,
    files,
    paste,
    update,
    content,
    hasCurrentDraft: !locked && !loading && (content || started),
    manual,
    submit,
    retry: () => submit(finishRequested.current),
    cancel,
    exit,
    discard,
    revise,
    create,
    recent,
    disabled,
    locked,
    loading,
    error,
    issue,
    thinking,
    saving,
    preparing,
    prepare,
  }
}
