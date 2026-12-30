import { Button } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { toolDisplayName } from '#universal/ai/toolDisplay.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { DraftHeading } from '../writing/DraftHeading.tsx'
import { writerLabel } from '../writing/writerLabel.ts'
import { WritingDraftEditor } from '../writing/writingDraft.tsx'
import { chatLinkHref } from './chatLinks.ts'
import { writingDraftRequest, type DraftSnapshot } from './chatWritingDrafts.ts'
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
  const editableSubject =
    /mail/i.test(draft.input.medium) &&
    !draft.input.gmailReplyTo &&
    (!selectedService || (selectedService !== 'slack' && !selectedService.startsWith('beeper:')))
  const applyChange = (next: WritingDraftView) => {
    const selected = delivery.serviceFor(draft.id)
    if (selected && next.id !== draft.id) delivery.chooseService(next.id, selected)
    onChange(next, draft.id)
  }
  return (
    <WritingDraftEditor
      {...props}
      draft={draft}
      disabled={props.disabled || delivery.busy}
      editableSubject={editableSubject}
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
