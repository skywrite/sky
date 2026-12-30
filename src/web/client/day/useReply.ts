import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReplyCommand, ReplyView } from '#lib/needsResponse/replies.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import type { DraftMutation } from '#lib/writingVoice/draftActions.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { askReply, replyApi, ReplyError } from './replyApi.ts'

/**
 * `answer` is what the owner already picked. The reply says that, and changes when they pick another.
 * `url` is where the page's replies are written, reviewed and sent.
 */
export function useReply(
  item: Pick<NeedsResponseItem, 'id' | 'version'>,
  onSent: () => void,
  answer?: string,
  url = `${replyApi}/reply`,
) {
  const { id, version } = item
  const [view, setView] = useState<ReplyView>()
  const [busy, setBusy] = useState<ReplyCommand['action']>()
  const [problem, setProblem] = useState('')
  const [approval, setApproval] = useState<ReplyView['approval']>()
  const [uncertain, setUncertain] = useState(false)
  const [reload, setReload] = useState(0)
  const active = useRef<AbortController | null>(null)
  const request = useCallback(
    (command: ReplyCommand, signal?: AbortSignal) => askReply<ReplyView>(url, { id, version, command }, signal),
    [url, id, version],
  )
  const process = useCallback(
    async (command: ReplyCommand, thenReview = false) => {
      if (active.current) return
      const controller = new AbortController()
      active.current = controller
      setBusy(command.action)
      setProblem('')
      try {
        const response = await request(command, controller.signal)
        if (controller.signal.aborted) return
        if (response.approval) {
          setApproval(response.approval)
          return
        }
        if (response.sent) {
          onSent()
          return
        }
        const answering = command.action === 'open' && answer !== undefined
        // Until the picked answer is written, a draft that may say something else stays out of sight.
        setView(answering ? { ...response, draft: undefined, plan: undefined } : response)
        if (command.action === 'open' && (answering || !response.draft)) {
          setBusy('compose')
          const draft = await request({ action: 'compose', answer }, controller.signal)
          if (!controller.signal.aborted) setView(draft)
        }
        if (thenReview && response.draft) {
          setBusy('review')
          const { id: draftId, revision } = response.draft
          const reviewed = await request({ action: 'review', draftId, revision }, controller.signal)
          if (!controller.signal.aborted) setApproval(reviewed.approval)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setApproval(undefined)
        if (command.action === 'send' && (!(error instanceof ReplyError) || error.uncertain)) {
          setUncertain(true)
          setProblem(
            error instanceof ReplyError
              ? error.message
              : 'Delivery is unconfirmed. Check the original conversation before taking another action.',
          )
        } else {
          setProblem(
            error instanceof ReplyError
              ? error.message
              : 'Sky lost the connection. Check your connection and try again.',
          )
        }
      } finally {
        if (active.current === controller) {
          active.current = null
          setBusy(undefined)
        }
      }
    },
    [request, onSent, answer],
  )
  useEffect(() => {
    void process({ action: 'open' })
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [process, reload])
  const draft = view?.draft
  const ref = draft ? { draftId: draft.id, revision: draft.revision } : undefined
  const mutate = async (change: unknown): Promise<WritingDraftView> => {
    if (!ref) throw new Error('Close and reopen this conversation to load its latest draft.')
    setBusy('change')
    try {
      const response = await request({
        action: 'change',
        ...ref,
        change: change as DraftMutation | { action: 'adopt' },
      })
      if (!response.draft) throw new Error('The draft is unavailable. Reopen this conversation.')
      setView(response)
      return response.draft
    } finally {
      setBusy(undefined)
    }
  }
  const stop = () => {
    active.current?.abort()
    active.current = null
    setBusy(undefined)
  }
  return {
    view,
    busy,
    problem,
    approval,
    uncertain,
    mutate,
    stop,
    reload: () => setReload((n) => n + 1),
    update: (next: WritingDraftView) => setView((previous) => previous && { ...previous, draft: next }),
    write: (text: string) => void process({ action: 'write', text }),
    rewrite: (instruction: string, selection?: string) => {
      if (ref) void process({ action: 'rewrite', ...ref, instruction, ...(selection ? { selection } : {}) })
    },
    review: () => {
      if (ref) void process({ action: 'review', ...ref })
    },
    /** Keeps these words as the draft, then shows who gets them and exactly how they read there. */
    reviewText: (text: string) => {
      if (!draft || !ref) return void process({ action: 'write', text }, true)
      if (text === draft.versions.at(-1)!.text) return void process({ action: 'review', ...ref })
      const edit = { action: 'edit' as const, revision: draft.revision, text, explanation: '' }
      void process({ action: 'change', ...ref, change: edit }, true)
    },
    /** Saves a final tweak from SendReview and refreshes the verified approval, throwing on refusal. */
    editAndReview: async (text: string) => {
      if (!draft || !ref) throw new Error('Close and reopen this reply to edit it.')
      setBusy('change')
      setProblem('')
      try {
        const edit = { action: 'edit' as const, revision: draft.revision, text, explanation: '' }
        const changed = await request({ action: 'change', ...ref, change: edit })
        if (!changed.draft) throw new Error('The draft is unavailable. Reopen this reply.')
        setView(changed)
        setBusy('review')
        const reviewed = await request({
          action: 'review',
          draftId: changed.draft.id,
          revision: changed.draft.revision,
        })
        if (!reviewed.approval) throw new Error('Sky could not refresh the review for your edited wording.')
        setApproval(reviewed.approval)
      } finally {
        setBusy(undefined)
      }
    },
    dismiss: () => setApproval(undefined),
    choose: (index: number, personId: string) => {
      if (approval) void process({ action: 'mention', approvalId: approval.approvalId, index, personId })
    },
    send: () => {
      if (approval) void process({ action: 'send', approvalId: approval.approvalId })
    },
  }
}
