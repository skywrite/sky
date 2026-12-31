import { useEffect, useRef, useState } from 'react'
import type { SlackRoot } from '#commands/all/slack/lib/dmReplies.ts'
import type { SlackSuggestion } from '#commands/all/slack/read/lib/targets.ts'
import type { BeeperRecipient, BeeperReply } from '#lib/beeper/destinations.ts'
import { addressLabel, emailDraftParts, sameRecipients } from '#lib/messaging/email.ts'
import type { EmailFileRef } from '#lib/messaging/emailFiles.ts'
import type { Destination, Review } from '#lib/messaging/send.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { EmailForm } from './emailRecipients.ts'
import type { BeeperAccountChoice } from './useMessageConnections.ts'

type Action = 'send' | 'save-slack-draft' | 'save-gmail-draft' | 'save-beeper-draft'
type Preview = { approvalId: string; review: Review; action: Action; updated?: boolean }
export type DeliveryChoice = {
  recipient?: Recipient
  beeper?: { account: BeeperAccountChoice; chat: BeeperRecipient; reply?: BeeperReply; file?: File }
  emailFiles?: (File | EmailFileRef)[]
  destination: Destination
  saveDraft: boolean
  sender: string
  workspace?: string | null
}
export type Recipient = Omit<SlackSuggestion, 'kind'> & {
  kind: Exclude<Destination['kind'], 'beeper'>
  lookup?: boolean
  thread?: SlackRoot
  peerId?: string
  memberIds?: string[]
}
type Result = {
  message: string
  url?: string
  beeperChat?: string
  error?: boolean
  sent?: { provider: 'gmail' | 'slack' | 'beeper'; label: string; url?: string; beeperChat?: string }
}
type Delivery = {
  draftId: string
  savedId?: string
  revision: number
  pending?: string
  preview?: Preview
  choice?: DeliveryChoice
  result?: Result
}

export function draftPath(chatId: string, draftId: string) {
  return `/chat/${encodeURIComponent(chatId)}/drafts/${encodeURIComponent(draftId)}`
}

function matchesSlack(recipient: Recipient | undefined, review: Extract<Review, { provider: 'slack' }>) {
  if (!recipient) return false
  if (recipient.kind === 'self') return review.targetId === review.senderId
  // For a DM the picker can know the D… conversation while the review names the verified U… user.
  return (
    !recipient.lookup &&
    recipient.label === review.label &&
    (recipient.id === review.targetId || (recipient.kind === 'dm' && recipient.id.startsWith('D')))
  )
}

// The first provider write can replace a provisional card with its saved id while the request is still in flight.
export function useMessageDelivery(
  chatId: string,
  initialEmail: (draft: WritingDraftView) => EmailForm,
  downloads: EmailFileRef[],
) {
  const [state, setState] = useState<Delivery>()
  // An explicit choice belongs to the draft, even when a new version moves its editor to another reply.
  const [services, setServices] = useState(() => new Map<string, string>())
  // Per-draft email attachment overrides; falls back to draft.input.attachments until edited by the owner.
  const [emailFilesByDraft, setEmailFilesByDraft] = useState(() => new Map<string, (File | EmailFileRef)[]>())
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    setState(undefined)
    setServices(new Map())
    setEmailFilesByDraft(new Map())
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [chatId])

  const buildForm = (input: unknown, files: (File | EmailFileRef)[], isEmail: boolean) => {
    if (!files.length) return undefined
    const form = new FormData()
    form.set('input', JSON.stringify(input))
    for (const file of files) {
      if (!(file instanceof File)) form.append('file', file.key)
      // FormData escapes quotes as %22. Encode the complete name so literal percent sequences survive too.
      else form.append('file', file, isEmail ? encodeURIComponent(file.name) : file.name)
    }
    return form
  }

  async function run(draft: WritingDraftView, choice?: { index: number; personId: string } | DeliveryChoice) {
    if (active.current) return
    const prior = state?.draftId === draft.id || state?.savedId === draft.id ? state : undefined
    const base = { draftId: draft.id, revision: draft.revision, savedId: prior?.savedId }
    const controller = new AbortController()
    active.current = controller
    const update = (change: Partial<Delivery>) => {
      if (!controller.signal.aborted) setState({ ...base, ...change })
    }
    const post = async (input: unknown, files: (File | EmailFileRef)[] = []) => {
      const email = Boolean(choice && 'destination' in choice && choice.destination.kind === 'gmail')
      const form = buildForm(input, files, email)
      const response = await fetch(`${draftPath(chatId, base.savedId ?? draft.id)}/send`, {
        method: 'POST',
        headers: form ? undefined : { 'Content-Type': 'application/json' },
        body: form ?? JSON.stringify(input),
        signal: controller.signal,
      })
      const data = await response.json()
      if (!response.ok) {
        update({
          savedId: data.draftId ?? base.savedId,
          result: {
            error: true,
            message: data.message ?? 'Check your connection and try again.',
            url: data.composerUrl,
          },
        })
        return
      }
      return data
    }
    let writing: Action | undefined
    try {
      let preview = prior?.preview
      if (choice && 'personId' in choice) {
        if (preview?.review.provider !== 'slack' || prior?.revision !== draft.revision) return
        update({ preview, choice: prior?.choice, pending: 'Updating mention…' })
        const data = await post({ action: 'choose-slack-mention', approvalId: preview.approvalId, ...choice })
        if (data)
          update({
            preview: { action: preview.action, approvalId: data.approvalId, review: data.review },
            choice: prior?.choice,
          })
        return
      }
      if (choice) {
        const { destination, recipient, saveDraft, sender, workspace, beeper, emailFiles = [] } = choice
        const provider = destination.kind === 'gmail' || destination.kind === 'beeper' ? destination.kind : 'slack'
        update({ pending: saveDraft && !recipient?.lookup ? 'Creating draft…' : 'Checking recipient…' })
        const data = await post(
          {
            action: saveDraft ? `review-${provider}-draft` : 'review',
            revision: draft.revision,
            destination,
          },
          beeper?.file ? [beeper.file] : emailFiles,
        )
        if (!data) return
        const review: Review = data.review
        if (
          review.provider === 'gmail' &&
          ((review.attachments?.length ?? 0) !== emailFiles.length ||
            emailFiles.some(
              (file, i) => file.name !== review.attachments?.[i]?.name || file.size !== review.attachments[i]?.size,
            ))
        ) {
          update({
            result: {
              error: true,
              message: 'The attachment list changed. Review the files again. Nothing was saved or sent.',
            },
          })
          return
        }
        if (
          review.provider !== provider ||
          (review.provider === 'beeper'
            ? !beeper ||
              review.accountID !== sender ||
              review.userId !== beeper.account.userId ||
              review.network !== beeper.account.network ||
              (beeper.account.identity && review.sender !== beeper.account.identity) ||
              review.targetId !== beeper.chat.id ||
              review.label !== beeper.chat.label ||
              review.detail !== beeper.chat.detail ||
              review.group !== beeper.chat.group ||
              review.reply?.id !== beeper.reply?.id ||
              review.reply?.excerpt !== beeper.reply?.excerpt ||
              review.reply?.author !== beeper.reply?.author ||
              review.attachment?.name !== beeper.file?.name ||
              review.attachment?.size !== beeper.file?.size ||
              review.text !== currentDraftVersion(draft).text
            : review.provider === 'gmail'
              ? review.account !== sender ||
                destination.kind !== 'gmail' ||
                review.replyTo?.threadId !== destination.replyTo?.threadId ||
                review.replyTo?.messageId !== destination.replyTo?.messageId ||
                !sameRecipients(review, destination) ||
                review.text !== emailDraftParts(currentDraftVersion(draft).text).body ||
                review.subject !== destination.subject
              : review.senderId !== sender ||
                (review.mentions?.length && review.text !== currentDraftVersion(draft).text) ||
                recipient?.thread?.url !== review.thread?.url ||
                recipient?.thread?.excerpt !== review.thread?.excerpt ||
                recipient?.thread?.title !== review.thread?.title ||
                recipient?.thread?.body !== review.thread?.body ||
                (recipient?.peerId &&
                  (recipient.peerId !== review.targetId ||
                    recipient.id !== (review.thread?.channel ?? review.dmChannel))) ||
                recipient?.memberIds?.join() !== review.memberIds?.join() ||
                (recipient?.thread && recipient.id !== review.targetId && recipient.id !== review.thread?.channel) ||
                (destination.kind === 'self' && review.targetId !== sender) ||
                (workspace && new URL(workspace).origin !== review.workspace))
        ) {
          update({
            result: {
              error: true,
              message: 'The account or destination changed. Choose it again. Nothing was saved or sent.',
            },
          })
          return
        }
        preview = { approvalId: data.approvalId, review, action: saveDraft ? `save-${provider}-draft` : 'send' }
        // Choosing a known destination under Create draft is the save gesture. A pasted link or a renamed
        // conversation needs a fresh choice with the resolved identity. Real sends always stop for review.
        if (
          !saveDraft ||
          (review.provider === 'slack' && (review.mentions?.length || !matchesSlack(recipient, review)))
        ) {
          update({ preview, choice })
          return
        }
      }
      if (!preview || controller.signal.aborted || (!choice && prior?.revision !== draft.revision)) return
      const { action, approvalId, review } = preview
      if (review.provider === 'slack' && review.mentions?.some((mention) => !mention.selected)) return
      writing = action
      update({
        pending: action === 'send' ? 'Sending…' : 'Creating draft…',
        preview: choice ? undefined : preview,
        choice: choice ?? prior?.choice,
      })
      const receipt = await post({ action, approvalId })
      if (!receipt) return
      const label =
        review.provider === 'gmail'
          ? addressLabel(review.to)
          : review.provider === 'slack' && review.thread
            ? `${review.label} · Thread reply`
            : review.label
      const app = review.provider === 'gmail' ? 'Gmail' : review.provider === 'beeper' ? 'Beeper' : 'Slack'
      update({
        result: {
          url: receipt.url,
          beeperChat: review.provider === 'beeper' ? review.targetId : undefined,
          message: action === 'send' ? `Sent to ${label} · Open in ${app}` : `Draft for ${label} · Open in ${app}`,
          ...(action === 'send' &&
            (receipt.url || review.provider === 'beeper') && {
              sent: {
                provider: review.provider,
                label,
                url: receipt.url,
                beeperChat: review.provider === 'beeper' ? review.targetId : undefined,
              },
            }),
        },
      })
    } catch {
      const message = !writing
        ? 'Sky could not check the destination. Check your connection and try again.'
        : writing === 'send'
          ? 'Sky lost the connection. Check your sent messages before trying again.'
          : `Check Drafts in ${writing === 'save-slack-draft' ? 'Slack' : writing === 'save-beeper-draft' ? 'Beeper' : 'Gmail'} before trying again. Nothing was sent.`
      update({ result: { error: true, message } })
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  async function reviseAndReview(
    draft: WritingDraftView,
    saveEdit: (draft: WritingDraftView) => Promise<WritingDraftView>,
    onSaved: (draft: WritingDraftView) => void,
    nextSubject?: string,
  ): Promise<void> {
    if (active.current) return
    const prior = state?.draftId === draft.id || state?.savedId === draft.id ? state : undefined
    const choice = prior?.choice
    if (!choice || prior?.revision !== draft.revision)
      throw new Error('This review expired. Close and review the latest draft.')
    const updated = await saveEdit(draft)
    const nextChoice: DeliveryChoice =
      choice.destination.kind === 'gmail' && nextSubject !== undefined
        ? { ...choice, destination: { ...choice.destination, subject: nextSubject } }
        : choice
    const { destination, saveDraft, emailFiles = [], beeper } = nextChoice
    const provider = destination.kind === 'gmail' || destination.kind === 'beeper' ? destination.kind : 'slack'
    const files = beeper?.file ? [beeper.file] : emailFiles
    const input = {
      action: saveDraft ? `review-${provider}-draft` : 'review',
      revision: updated.revision,
      destination,
    }
    const form = buildForm(input, files, destination.kind === 'gmail')
    const response = await fetch(`${draftPath(chatId, updated.id)}/send`, {
      method: 'POST',
      headers: form ? undefined : { 'Content-Type': 'application/json' },
      body: form ?? JSON.stringify(input),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.review || !data?.approvalId) {
      onSaved(updated)
      throw new Error(data?.message ?? 'Your edit was saved, but Sky could not refresh the review.')
    }
    // Advance delivery state and draft record in the same render so SendReview stays seamless,
    // and carry `updated` on the preview so adopting an unsaved draft id preserves the badge.
    setState({
      draftId: updated.id,
      savedId: updated.id,
      revision: updated.revision,
      preview: {
        approvalId: data.approvalId,
        review: data.review,
        action: saveDraft ? `save-${provider}-draft` : 'send',
        updated: true,
      },
      choice: nextChoice,
    })
    onSaved(updated)
  }

  const setEmailFiles = (id: string, files: (File | EmailFileRef)[]) => {
    setEmailFilesByDraft((current) => new Map(current).set(id, files))
  }

  async function updateAttachmentsAndReview(
    draft: WritingDraftView,
    nextFiles: (File | EmailFileRef)[],
  ): Promise<void> {
    if (active.current) return
    const prior = state?.draftId === draft.id || state?.savedId === draft.id ? state : undefined
    const choice = prior?.choice
    if (!choice || choice.destination.kind !== 'gmail' || prior?.revision !== draft.revision) {
      setEmailFiles(draft.id, nextFiles)
      return
    }
    const nextChoice: DeliveryChoice = { ...choice, emailFiles: nextFiles }
    const input = {
      action: nextChoice.saveDraft ? 'review-gmail-draft' : 'review',
      revision: draft.revision,
      destination: nextChoice.destination,
    }
    const form = buildForm(input, nextFiles, true)
    const response = await fetch(`${draftPath(chatId, prior.savedId ?? draft.id)}/send`, {
      method: 'POST',
      headers: form ? undefined : { 'Content-Type': 'application/json' },
      body: form ?? JSON.stringify(input),
    })
    const data = (await response.json().catch(() => ({}))) as {
      approvalId?: string
      review?: Review
      message?: string
    }
    if (!response.ok || !data.review || !data.approvalId) {
      throw new Error(data.message ?? 'Sky could not update the attachments for this review.')
    }
    setEmailFilesByDraft((current) => {
      const next = new Map(current)
      next.set(draft.id, nextFiles)
      if (prior.savedId && prior.savedId !== draft.id) next.set(prior.savedId, nextFiles)
      return next
    })
    setState({
      ...prior,
      preview: {
        approvalId: data.approvalId,
        review: data.review,
        action: nextChoice.saveDraft ? 'save-gmail-draft' : 'send',
        updated: prior.preview?.updated,
      },
      choice: nextChoice,
    })
  }

  const emailFilesFor = (draft: WritingDraftView): (File | EmailFileRef)[] =>
    emailFilesByDraft.get(draft.id) ?? draft.input.attachments ?? []

  return {
    initialEmail,
    downloads,
    serviceFor: (id: string) => services.get(id),
    chooseService: (id: string, service: string) => setServices((current) => new Map(current).set(id, service)),
    emailFilesFor,
    setEmailFiles,
    carryDraftState: (fromId: string, toId: string) => {
      if (fromId === toId) return
      const service = services.get(fromId)
      if (service) setServices((current) => new Map(current).set(toId, service))
      const files = emailFilesByDraft.get(fromId)
      if (files) setEmailFilesByDraft((current) => new Map(current).set(toId, files))
    },
    forDraft: (draft: WritingDraftView) =>
      (state?.draftId === draft.id || state?.savedId === draft.id) && state.revision === draft.revision
        ? state
        : undefined,
    busy: !!state?.pending,
    run,
    reviseAndReview,
    updateAttachmentsAndReview,
    dismiss: () => {
      if (!active.current)
        setState((current) =>
          current?.savedId ? { ...current, result: undefined, preview: undefined, choice: undefined } : undefined,
        )
    },
  }
}

export type MessageDelivery = ReturnType<typeof useMessageDelivery>
