import { Button } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import { emailDraftParts } from '#lib/messaging/email.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { DraftHeading } from '../writing/DraftHeading.tsx'
import { writerLabel } from '../writing/writerLabel.ts'
import { WritingDraftEditor } from '../writing/writingDraft.tsx'
import { chatLinkHref } from './chatLinks.ts'
import { writingDraftRequest, type DraftSnapshot } from './chatWritingDrafts.ts'
import { DraftAttachmentsBar } from './DraftAttachmentsBar.tsx'
import { SendMessage } from './SendMessage.tsx'
import type { MessageDelivery } from './useMessageDelivery.ts'

export const writingDraftAnchor = (chatId: string, id: string) => `writing-draft-${chatId}-${id}`

export function ChatWritingDraft({
  chatId,
  draft,
  snapshot,
  delivery,
  onChange,
  ...props
}: {
  chatId: string
  draft: WritingDraftView
  snapshot?: DraftSnapshot
  disabled?: boolean
  /** The first use saves an unsaved draft under its own id; `shownId` names the frame it replaces. */
  onChange: (draft: WritingDraftView, shownId?: string) => void
  onAsk?: (draft: WritingDraftView) => void
  delivery: MessageDelivery
}) {
  if (snapshot) return <WritingDraftSnapshot draft={draft} snapshot={snapshot} />
  const selectedService = delivery.serviceFor(draft.id)
  const isBeeperNetwork =
    !draft.input.gmailReplyTo &&
    /\b(Beeper|Signal|iMessage|SMS|WhatsApp|Telegram|Discord|Messenger|Instagram|LinkedIn|Google Messages|Google Voice|Google Chat|Viber|WeChat|LINE|Tumblr|X DM)\b/i.test(
      draft.input.medium,
    )
  const viaBeeper = selectedService ? selectedService.startsWith('beeper:') : isBeeperNetwork
  const isEmail =
    !viaBeeper &&
    (selectedService
      ? selectedService !== 'slack'
      : Boolean(draft.input.gmailReplyTo) || /mail/i.test(draft.input.medium))
  const editableSubject = isEmail && !draft.input.gmailReplyTo
  const current = currentDraftVersion(draft)
  const deliveryState = delivery.forDraft(draft)
  const isSent = Boolean(current.deliveries?.some((d) => d.url || d.beeperMessageID) || deliveryState?.result?.sent)
  const emailFiles = delivery.emailFilesFor(draft)
  const applyChange = (next: WritingDraftView) => {
    delivery.carryDraftState(draft.id, next.id)
    onChange(next, draft.id)
  }
  return (
    <WritingDraftEditor
      {...props}
      draft={draft}
      disabled={props.disabled || delivery.busy}
      editableSubject={editableSubject}
      attachmentsBar={
        isEmail && !isSent ? (
          <DraftAttachmentsBar
            files={emailFiles}
            chatFiles={delivery.downloads}
            bodyText={emailDraftParts(current.text).body}
            replying={Boolean(draft.input.gmailReplyTo)}
            disabled={props.disabled || delivery.busy}
            onChange={(next) => delivery.setEmailFiles(draft.id, next)}
          />
        ) : undefined
      }
      sendControls={(disabled) => (
        <SendMessage
          chatId={chatId}
          draft={draft}
          delivery={delivery}
          disabled={disabled}
          onDraftChange={applyChange}
        />
      )}
      unsaved={draft.unsaved}
      failedEdit={draft.failedEdit}
      anchor={writingDraftAnchor(chatId, draft.id)}
      onChange={applyChange}
      onRewrite={(instruction, selection, signal) =>
        writingDraftRequest(
          chatId,
          draft.id,
          { action: 'rewrite', revision: draft.revision, instruction, ...(selection ? { selection } : {}) },
          signal,
        )
      }
      mutate={(body, signal) => writingDraftRequest(chatId, draft.id, body, signal)}
    />
  )
}

function WritingDraftSnapshot({ draft, snapshot }: { draft: WritingDraftView; snapshot: DraftSnapshot }) {
  const { text, agentModel } = snapshot
  const html = useMemo(() => renderStatic(text, chatLinkHref), [text])
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (copy === 'idle') return
    const timer = setTimeout(() => setCopy('idle'), 1800)
    return () => clearTimeout(timer)
  }, [copy])
  const modelTitle = agentModel ? `${toolDisplayName('me_voice')} · ${writerLabel(agentModel)}` : undefined
  return (
    <section
      className="sky-writing-draft"
      aria-label={`Earlier draft${draft.input.recipient ? ` to ${draft.input.recipient}` : ''}`}
    >
      <header className="sky-writing-draft-head">
        <DraftHeading input={draft.input} />
        <span className="sky-writing-draft-version" title={modelTitle}>
          Earlier version
        </span>
      </header>
      <div className="sky-writing-draft-body">
        <RenderedHtml className="sky-rendered" html={html} />
      </div>
      <div className="sky-writing-draft-actions">
        <Button
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(text).then(
              () => setCopy('copied'),
              () => setCopy('failed'),
            )
          }}
        >
          {copy === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {copy === 'failed' && (
        <p className="sky-writing-draft-error" role="alert">
          Copy failed. You can select and copy the draft text.
        </p>
      )}
    </section>
  )
}
