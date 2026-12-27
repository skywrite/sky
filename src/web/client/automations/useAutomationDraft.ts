import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AutomationProposal,
  AutomationSetup,
  AutomationSetupRequest,
  AutomationSetupResponse,
  AutomationSources,
} from '#lib/automations/setupTypes.ts'
import type { AutomationTrialResult } from '#lib/automations/trial.ts'
import type {
  ApproveDraftResult,
  AutomationDraft,
  AutomationDraftOpening,
  AutomationDraftSummary,
} from '../../../service/handler/automations/drafts.ts'
import type { DraftReport } from '../../../service/handler/automations/mod.ts'

export const AUTOMATION_DRAFTS_CHANGED = 'sky-automation-drafts-changed'
export const AUTOMATIONS_CHANGED = 'sky-automations-changed'

export function notifyAutomationDraftsChanged() {
  window.dispatchEvent(new Event(AUTOMATION_DRAFTS_CHANGED))
}

export function notifyAutomationsChanged() {
  window.dispatchEvent(new Event(AUTOMATIONS_CHANGED))
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function apiRequest<T>(
  url: string,
  options?: { method?: string; body?: unknown; signal?: AbortSignal; keepalive?: boolean },
): Promise<T> {
  const response = await fetch(`/automations/_api/${url}`, {
    method: options?.method ?? (options?.body !== undefined ? 'POST' : 'GET'),
    headers: options?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options?.signal,
    keepalive: options?.keepalive,
  })
  const result = (await response.json().catch(() => ({}))) as T & { message?: string }
  if (!response.ok) {
    throw new ApiError(result.message ?? `The service answered ${response.status}.`, response.status)
  }
  return result
}

export function emptyAutomationDraft(options: {
  requestId?: string
  request?: string
  revise?: string
  step?: AutomationDraft['step']
}): AutomationDraft {
  return {
    requestId: options.requestId ?? crypto.randomUUID(),
    ...(options.revise ? { revise: options.revise } : {}),
    request: options.request ?? '',
    answers: [],
    choices: [],
    answer: '',
    sources: { include: [], exclude: [], setupOnly: [] },
    edited: [],
    proposals: [],
    gaps: [],
    related: [],
    destination: 'automation',
    understanding: '',
    reply: '',
    question: null,
    step: options.step ?? 'intro',
  }
}

export function combinedReply(draft: AutomationDraft): string {
  return [...(draft.choices ?? []), draft.answer.trim()].filter(Boolean).join('\n\n')
}

export function hasDraftContent(draft: AutomationDraft): boolean {
  return Boolean(
    draft.request.trim() ||
    draft.answers.length ||
    draft.setup?.commands.length ||
    draft.proposal ||
    draft.gaps.length ||
    draft.sources.include.length ||
    draft.sources.exclude.length ||
    draft.sources.setupOnly.length,
  )
}

export function proposalFromWire(
  wire: DraftReport & { setup?: AutomationSetup },
  fallbackSetup?: AutomationSetup,
): AutomationProposal {
  const setup: AutomationSetup = wire.setup ??
    fallbackSetup ?? {
      commands: wire.commands ?? [{ run: wire.run, args: wire.args ?? {} }],
      name: wire.name,
      brief: wire.brief,
      until: wire.until,
      template: wire.contents,
      ...(wire.revised ? { revise: wire.name } : {}),
    }
  return {
    name: wire.name,
    contents: wire.contents,
    run: wire.run,
    commands: setup.commands,
    trigger: wire.trigger,
    frame: wire.frame,
    brief: wire.brief,
    revised: wire.revised,
    ...(wire.args ? { args: wire.args } : {}),
    ...(wire.until ? { until: wire.until } : {}),
    setup,
  }
}

function appendProposalLocal(draft: AutomationDraft, proposal: AutomationProposal, nextRev: number): AutomationDraft {
  const last = draft.proposals.at(-1)
  const proposals =
    last && last.contents === proposal.contents && last.name === proposal.name
      ? draft.proposals
      : [
          ...draft.proposals,
          {
            ...proposal,
            draftRevision: nextRev,
            savedAt: '',
          },
        ].slice(-20)
  return {
    ...draft,
    proposal,
    setup: proposal.setup,
    proposals,
  }
}

/** List unfinished durable drafts, refreshed on focus and after any draft write. */
export function useAutomationDrafts(): {
  drafts: AutomationDraftSummary[]
  refresh: () => void
  discardDraft: (draft: AutomationDraftSummary) => Promise<void>
} {
  const [drafts, setDrafts] = useState<AutomationDraftSummary[]>([])
  useEffect(() => {
    let alive = true
    const read = () => {
      void apiRequest<AutomationDraftSummary[]>('drafts')
        .then((rows) => {
          if (alive) setDrafts(rows)
        })
        .catch(() => {})
    }
    read()
    window.addEventListener('focus', read)
    window.addEventListener(AUTOMATION_DRAFTS_CHANGED, read)
    window.addEventListener(AUTOMATIONS_CHANGED, read)
    return () => {
      alive = false
      window.removeEventListener('focus', read)
      window.removeEventListener(AUTOMATION_DRAFTS_CHANGED, read)
      window.removeEventListener(AUTOMATIONS_CHANGED, read)
    }
  }, [])

  const discardDraft = useCallback(async (draft: AutomationDraftSummary) => {
    await apiRequest(`drafts/${encodeURIComponent(draft.id)}/discard`, {
      method: 'POST',
      body: { revision: draft.revision },
    })
    setDrafts((rows) => rows.filter((row) => row.id !== draft.id))
    notifyAutomationDraftsChanged()
  }, [])

  return { drafts, refresh: notifyAutomationDraftsChanged, discardDraft }
}

export interface UseAutomationDraftOptions {
  draftId: string | null
  initialRequest?: string
  revise?: string
  onDraftUrl?: (id: string) => void
  onApproved: (name: string) => void
  onDiscarded?: () => void
}

export function useAutomationDraft({
  draftId,
  initialRequest = '',
  revise,
  onDraftUrl,
  onApproved,
  onDiscarded,
}: UseAutomationDraftOptions) {
  const [data, setData] = useState<AutomationDraft>(() =>
    emptyAutomationDraft({ requestId: draftId ?? crypto.randomUUID(), request: initialRequest, revise }),
  )
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(Boolean(draftId))
  const [thinking, setThinking] = useState(false)
  const [trying, setTrying] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [approveError, setApproveError] = useState<string | null>(null)
  const [trialResult, setTrialResult] = useState<AutomationTrialResult | null>(null)
  const [trialError, setTrialError] = useState<string | null>(null)
  const [saveWarning, setSaveWarning] = useState<string | null>(null)
  const [draftsSupported, setDraftsSupported] = useState(true)

  const revisionRef = useRef(0)
  const sentRef = useRef('')
  const writingRef = useRef(Promise.resolve())
  const controllerRef = useRef<AbortController | null>(null)
  const latestRef = useRef<AutomationDraft | null>(null)
  const pendingActionRef = useRef(false)
  const discardedRef = useRef(false)
  const lockedRef = useRef(false)
  const approvalAttemptRef = useRef<{ revision: number; operationId: string } | null>(null)
  const draftsSupportedRef = useRef(true)
  const promotedIdRef = useRef<string | null>(null)
  const activeIdRef = useRef<string | null>(draftId)
  const loadedOrSavedIdRef = useRef<string | null>(null)

  const content = hasDraftContent(data)
  const busy = loading || thinking || trying || saving

  const checkpoint = useCallback(async (draft: AutomationDraft, keepalive = false): Promise<number> => {
    if (!draftsSupportedRef.current || discardedRef.current || lockedRef.current) return revisionRef.current
    const serialized = JSON.stringify(draft)
    const job = writingRef.current.then(async () => {
      if (discardedRef.current || lockedRef.current) return revisionRef.current
      if (sentRef.current === serialized && revisionRef.current > 0) return revisionRef.current
      try {
        const result = await apiRequest<{ revision: number }>('drafts', {
          method: 'POST',
          body: { data: draft, revision: revisionRef.current },
          keepalive,
        })
        sentRef.current = serialized
        revisionRef.current = result.revision
        loadedOrSavedIdRef.current = draft.requestId
        setRevision(result.revision)
        setSaveWarning(null)
        notifyAutomationDraftsChanged()
        return result.revision
      } catch (err) {
        if (err instanceof ApiError && err.status === 501) {
          draftsSupportedRef.current = false
          setDraftsSupported(false)
          return revisionRef.current
        }
        const message = err instanceof Error ? err.message : 'Could not save this draft.'
        setSaveWarning(message)
        throw err
      }
    })
    writingRef.current = job.then(
      () => {},
      () => {},
    )
    return job
  }, [])

  const reset = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    activeIdRef.current = null
    promotedIdRef.current = null
    loadedOrSavedIdRef.current = null
    discardedRef.current = false
    lockedRef.current = false
    approvalAttemptRef.current = null
    revisionRef.current = 0
    sentRef.current = ''
    latestRef.current = null
    const fresh = emptyAutomationDraft({ request: initialRequest, revise })
    setRevision(0)
    setError(null)
    setApproveError(null)
    setTrialResult(null)
    setTrialError(null)
    setSaveWarning(null)
    setThinking(false)
    setTrying(false)
    setData(fresh)
  }, [initialRequest, revise])

  // Load durable draft when opening `/automations/new/<draftId>`, or reset when navigating to fresh `/automations/new`
  useEffect(() => {
    if (draftId && (promotedIdRef.current === draftId || loadedOrSavedIdRef.current === draftId)) {
      promotedIdRef.current = null
      activeIdRef.current = draftId
      setLoading(false)
      return
    }
    if (!draftId) {
      if (activeIdRef.current !== null) {
        reset()
      }
      setLoading(false)
      return
    }
    activeIdRef.current = draftId
    discardedRef.current = false
    lockedRef.current = false
    approvalAttemptRef.current = null
    let alive = true
    const job = new AbortController()
    setLoading(true)
    setError(null)
    setApproveError(null)
    void apiRequest<AutomationDraftOpening>(`drafts/${encodeURIComponent(draftId)}`, { signal: job.signal })
      .then((opening) => {
        if (!alive || job.signal.aborted) return
        if ('automationName' in opening) {
          onApproved(opening.automationName)
          return
        }
        if ('empty' in opening) {
          const fresh = emptyAutomationDraft({ requestId: draftId, request: initialRequest, revise })
          loadedOrSavedIdRef.current = fresh.requestId
          setData(fresh)
          revisionRef.current = 0
          setRevision(0)
          sentRef.current = ''
        } else {
          loadedOrSavedIdRef.current = opening.data.requestId
          setData(opening.data)
          revisionRef.current = opening.revision
          setRevision(opening.revision)
          sentRef.current = JSON.stringify(opening.data)
        }
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!alive || job.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not open this draft.')
        setLoading(false)
      })
    return () => {
      alive = false
      job.abort()
    }
  }, [draftId])

  // Debounced autosave & pagehide flush once a draft has moved past the untouched intro prompt
  useEffect(() => {
    const persistable = data.step !== 'intro' || revisionRef.current > 0 || Boolean(draftId)
    latestRef.current =
      persistable && content && !loading && !thinking && !saving && !discardedRef.current && !lockedRef.current
        ? data
        : null
    if (!latestRef.current) return
    const timer = window.setTimeout(() => {
      if (!pendingActionRef.current && latestRef.current) {
        void checkpoint(latestRef.current).catch(() => {})
      }
    }, 450)
    return () => window.clearTimeout(timer)
  }, [data, draftId, content, loading, thinking, saving, checkpoint])

  useEffect(() => {
    const flush = () => {
      if (latestRef.current && !pendingActionRef.current && !discardedRef.current && !lockedRef.current) {
        void checkpoint(latestRef.current, true).catch(() => {})
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [checkpoint])

  const update = useCallback(
    (changes: Partial<AutomationDraft>, editedKeys: string[] = []) => {
      if (loading || thinking || trying || saving || lockedRef.current) return
      setError(null)
      setApproveError(null)
      if ('proposal' in changes || 'setup' in changes || 'sources' in changes) {
        setTrialResult(null)
        setTrialError(null)
      }
      approvalAttemptRef.current = null
      setData((prev) => ({
        ...prev,
        ...changes,
        edited: editedKeys.length ? [...new Set([...prev.edited, ...editedKeys])] : prev.edited,
      }))
    },
    [loading, thinking, trying, saving],
  )

  const updateSources = useCallback(
    (next: AutomationSources) => {
      update({ sources: next }, ['sources'])
    },
    [update],
  )

  const cancel = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setThinking(false)
  }, [])

  const submitTurn = useCallback(
    async (options?: { text?: string; finish?: boolean; keepSimple?: boolean }) => {
      if (controllerRef.current || pendingActionRef.current || loading || thinking || saving) return
      const isIntro = data.step === 'intro'
      const trimmedText = options?.text !== undefined ? options.text : isIntro ? data.request : data.answer
      const current: AutomationDraft = isIntro ? { ...data, request: trimmedText } : { ...data, answer: trimmedText }
      const requestText = current.request.trim()
      if (!requestText) return

      const replyText = combinedReply(current)
      if (!isIntro && !options?.finish && !options?.keepSimple && !replyText) return

      const nextAnswers =
        !isIntro && (replyText || options?.keepSimple)
          ? [
              ...current.answers,
              {
                field: current.question?.field ?? 'followup',
                question: current.question?.prompt ?? 'Follow-up',
                ...(current.reply ? { reply: current.reply } : {}),
                answer: options?.keepSimple
                  ? 'Keep this as a simple scheduled automation rather than an agent or one-off chat.'
                  : replyText,
              },
            ]
          : current.answers

      const draftBeforeCall: AutomationDraft = {
        ...current,
        answers: nextAnswers,
        answer: '',
        choices: [],
        destination: options?.keepSimple ? 'automation' : current.destination,
        destinationReason: options?.keepSimple ? undefined : current.destinationReason,
        step: current.step === 'intro' ? 'conversation' : current.step,
      }

      if (!draftId && onDraftUrl) {
        promotedIdRef.current = draftBeforeCall.requestId
        onDraftUrl(draftBeforeCall.requestId)
      }

      setError(null)
      setApproveError(null)
      setTrialResult(null)
      setTrialError(null)
      approvalAttemptRef.current = null
      setData(draftBeforeCall)
      setThinking(true)
      const job = new AbortController()
      controllerRef.current = job

      // Persist the user's message immediately so reload preserves it even if inference fails.
      void checkpoint(draftBeforeCall).catch(() => {})

      const setupRequest: AutomationSetupRequest = {
        request: requestText,
        ...(draftBeforeCall.revise ? { revise: draftBeforeCall.revise } : {}),
        answers: nextAnswers,
        sources: draftBeforeCall.sources,
        ...(draftBeforeCall.setup ? { currentSetup: draftBeforeCall.setup } : {}),
        edited: draftBeforeCall.edited,
        ...(draftBeforeCall.corrections ? { corrections: draftBeforeCall.corrections } : {}),
        ...(options?.finish ? { finish: true } : {}),
      }

      try {
        let response: AutomationSetupResponse
        try {
          response = await apiRequest<AutomationSetupResponse>('setup', {
            method: 'POST',
            body: setupRequest,
            signal: job.signal,
          })
        } catch (setupErr) {
          if (setupErr instanceof ApiError && setupErr.status === 501) {
            // Backwards-compatible fallback when running against a minimal test host without /setup.
            const legacy = await apiRequest<DraftReport & { setup: AutomationSetup }>('draft', {
              method: 'POST',
              body: draftBeforeCall.revise
                ? { request: replyText || requestText, revise: draftBeforeCall.revise }
                : { request: requestText },
              signal: job.signal,
            })
            const proposal = proposalFromWire(legacy)
            response = {
              destination: 'automation',
              understanding: proposal.brief || requestText,
              reply: 'Prepared a draft proposal. Review or customize the schedule and commands before turning it on.',
              proposal,
              gaps: [],
              related: [],
              question: null,
              ready: true,
            }
          } else {
            throw setupErr
          }
        }

        if (job.signal.aborted) return

        let nextDraft: AutomationDraft = {
          ...draftBeforeCall,
          destination: options?.keepSimple ? 'automation' : response.destination,
          destinationReason: options?.keepSimple ? undefined : response.destinationReason,
          understanding: response.understanding,
          reply: response.reply,
          gaps: response.gaps,
          related: response.related,
          question: response.question,
          proposal: response.proposal ?? undefined,
          setup: response.proposal?.setup ?? draftBeforeCall.setup,
          step: 'conversation',
        }
        if (response.proposal) {
          nextDraft = appendProposalLocal(nextDraft, response.proposal, revisionRef.current + 1)
        }
        const savedRev = await checkpoint(nextDraft).catch(() => revisionRef.current)
        if (job.signal.aborted) return
        if (response.proposal && savedRev > 0 && nextDraft.proposals.length > 0) {
          const updatedProposals = nextDraft.proposals.map((entry, idx, list) =>
            idx === list.length - 1 ? { ...entry, draftRevision: savedRev } : entry,
          )
          nextDraft = { ...nextDraft, proposals: updatedProposals }
        }
        setData(nextDraft)
      } catch (err) {
        if (!job.signal.aborted) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not prepare this automation. Your request is still here — retry or configure manually.',
          )
          // Keep the user on intro if their very first request failed before getting any reply.
          if (isIntro && !data.reply && !data.proposal) {
            setData((prev) => ({ ...prev, step: 'intro' }))
          }
        }
      } finally {
        if (controllerRef.current === job) {
          controllerRef.current = null
          setThinking(false)
        }
      }
    },
    [data, draftId, loading, thinking, saving, checkpoint, onDraftUrl],
  )

  const previewSetup = useCallback(
    async (setup: AutomationSetup, editedFields: string[] = ['commands', 'schedule', 'brief', 'name']) => {
      if (pendingActionRef.current || loading || thinking || trying || saving) return
      setError(null)
      setApproveError(null)
      setTrialResult(null)
      setTrialError(null)
      approvalAttemptRef.current = null
      setThinking(true)
      try {
        const wire = await apiRequest<DraftReport>('preview', {
          method: 'POST',
          body: data.revise ? { ...setup, revise: data.revise } : setup,
        })
        const proposal = proposalFromWire(wire, { ...setup, template: wire.contents })
        const nextEdited = [...new Set([...data.edited, ...editedFields])]
        const base: AutomationDraft = {
          ...data,
          setup: proposal.setup,
          proposal,
          edited: nextEdited,
          gaps: [],
          step: 'review',
        }
        let nextDraft = appendProposalLocal(base, proposal, revisionRef.current + 1)
        const savedRev = await checkpoint(nextDraft).catch(() => revisionRef.current)
        if (savedRev > 0 && nextDraft.proposals.length > 0) {
          nextDraft = {
            ...nextDraft,
            proposals: nextDraft.proposals.map((entry, idx, list) =>
              idx === list.length - 1 ? { ...entry, draftRevision: savedRev } : entry,
            ),
          }
        }
        if (!draftId && onDraftUrl) {
          promotedIdRef.current = nextDraft.requestId
          onDraftUrl(nextDraft.requestId)
        }
        setData(nextDraft)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not validate this automation.')
      } finally {
        setThinking(false)
      }
    },
    [data, draftId, loading, thinking, saving, checkpoint, onDraftUrl],
  )

  const restoreProposal = useCallback(
    async (proposal: AutomationProposal) => {
      if (pendingActionRef.current || loading || thinking || trying || saving) return
      setError(null)
      setApproveError(null)
      setTrialResult(null)
      setTrialError(null)
      approvalAttemptRef.current = null
      let nextDraft: AutomationDraft = appendProposalLocal(
        {
          ...data,
          proposal,
          setup: proposal.setup,
          edited: [...new Set([...data.edited, 'commands', 'schedule', 'brief', 'name'])],
        },
        proposal,
        revisionRef.current + 1,
      )
      const savedRev = await checkpoint(nextDraft).catch(() => revisionRef.current)
      if (savedRev > 0 && nextDraft.proposals.length > 0) {
        nextDraft = {
          ...nextDraft,
          proposals: nextDraft.proposals.map((entry, idx, list) =>
            idx === list.length - 1 ? { ...entry, draftRevision: savedRev } : entry,
          ),
        }
      }
      setData(nextDraft)
    },
    [data, loading, thinking, saving, checkpoint],
  )

  const runTrial = useCallback(async () => {
    if (!data.proposal || pendingActionRef.current || loading || thinking || trying || saving) return
    setTrying(true)
    setTrialError(null)
    try {
      const result = await apiRequest<AutomationTrialResult>('trial', {
        method: 'POST',
        body: {
          name: data.proposal.name,
          contents: data.proposal.contents,
          revising: Boolean(data.revise),
          ...(data.sources.setupOnly.length ? { setupOnlySources: data.sources.setupOnly } : {}),
        },
      })
      setTrialResult(result)
    } catch (err) {
      setTrialResult(null)
      setTrialError(err instanceof Error ? err.message : 'Could not run a safe trial for this automation.')
    } finally {
      setTrying(false)
    }
  }, [data.proposal, data.revise, data.sources.setupOnly, loading, thinking, trying, saving])

  const clearTrial = useCallback(() => {
    setTrialResult(null)
    setTrialError(null)
  }, [])

  const approve = useCallback(async () => {
    if (!data.proposal || pendingActionRef.current || loading || thinking || saving) return
    pendingActionRef.current = true
    setSaving(true)
    setError(null)
    setApproveError(null)
    try {
      // Ensure the reviewed proposal is persisted and reuse the exact same revision on retries after lost responses.
      let targetRevision = approvalAttemptRef.current?.revision
      let operationId = approvalAttemptRef.current?.operationId
      if (targetRevision === undefined || !operationId) {
        targetRevision = await checkpoint(data)
        operationId = `draft:${data.requestId}:r${targetRevision}`
        approvalAttemptRef.current = { revision: targetRevision, operationId }
      }

      if (draftsSupportedRef.current && targetRevision > 0) {
        const result = await apiRequest<ApproveDraftResult>(`drafts/${encodeURIComponent(data.requestId)}/approve`, {
          method: 'POST',
          body: { revision: targetRevision },
        })
        lockedRef.current = true
        notifyAutomationsChanged()
        notifyAutomationDraftsChanged()
        onApproved(result.name)
        return
      }

      // Fallback when host has no durable drafts mounted
      const proposal = data.proposal
      if (data.revise) {
        await apiRequest(`automation/${encodeURIComponent(data.revise)}/save`, {
          method: 'POST',
          body: { contents: proposal.contents, operationId },
        })
        lockedRef.current = true
        notifyAutomationsChanged()
        onApproved(data.revise)
      } else {
        await apiRequest('create', {
          method: 'POST',
          body: { name: proposal.name, contents: proposal.contents, operationId },
        })
        lockedRef.current = true
        notifyAutomationsChanged()
        onApproved(proposal.name)
      }
    } catch (err) {
      setApproveError(
        err instanceof Error
          ? err.message
          : 'Could not confirm saving this automation. Retry to finish saving the exact same revision.',
      )
    } finally {
      pendingActionRef.current = false
      setSaving(false)
    }
  }, [data, loading, thinking, saving, checkpoint, onApproved])

  const discard = useCallback(async () => {
    if (pendingActionRef.current || loading || saving) return
    pendingActionRef.current = true
    setSaving(true)
    setError(null)
    try {
      cancel()
      discardedRef.current = true
      latestRef.current = null
      await writingRef.current
      if (draftsSupportedRef.current && (revisionRef.current > 0 || draftId)) {
        await apiRequest(`drafts/${encodeURIComponent(data.requestId)}/discard`, {
          method: 'POST',
          body: { revision: revisionRef.current },
        })
        notifyAutomationDraftsChanged()
      }
      onDiscarded?.()
    } catch (err) {
      discardedRef.current = false
      setError(err instanceof Error ? err.message : 'Could not discard this draft.')
    } finally {
      pendingActionRef.current = false
      setSaving(false)
    }
  }, [cancel, data.requestId, draftId, loading, saving, onDiscarded])

  const openManual = useCallback(() => {
    setError(null)
    setApproveError(null)
    approvalAttemptRef.current = null
    setData((prev) => ({
      ...prev,
      proposal: undefined,
      step: 'manual',
    }))
  }, [])

  const openConversation = useCallback(() => {
    setError(null)
    setApproveError(null)
    setData((prev) => ({
      ...prev,
      step: prev.answers.length || prev.reply || prev.proposal || prev.gaps.length ? 'conversation' : 'intro',
    }))
  }, [])

  return {
    data,
    revision,
    loading,
    thinking,
    trying,
    saving,
    busy,
    content,
    error,
    approveError,
    trialResult,
    trialError,
    saveWarning,
    draftsSupported,
    update,
    updateSources,
    submitTurn,
    previewSetup,
    restoreProposal,
    runTrial,
    clearTrial,
    approve,
    discard,
    cancel,
    reset,
    openManual,
    openConversation,
    checkpoint,
  }
}
