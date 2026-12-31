import { Button, Modal, Textarea } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useMemo, useState } from 'react'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { addressLabel } from '#lib/messaging/email.ts'
import { emailFileError, mentionsAttachment, type EmailFileRef } from '#lib/messaging/emailFiles.ts'
import type { Review } from '#lib/messaging/send.ts'
import { MAX_WRITING_CHARS } from '#lib/writingVoice/types.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { AttachFileMenu } from './AttachFileMenu.tsx'
import { AttachmentChip, formatAttachmentSize } from './AttachmentChip.tsx'
import { chatLinkHref, onChatLinkClick } from './chatLinks.ts'
import { suggestedChatAttachment } from './DraftAttachmentsBar.tsx'
import { SlackMentionPreview } from './SlackMentionPreview.tsx'
import './SendMessage.css'

const editIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m15 5 4 4 M4 20l4.5-1L21 6.5a1.5 1.5 0 0 0 0-2L19.5 3a1.5 1.5 0 0 0-2 0L5 15.5Z" />
  </svg>
)

const warnIcon = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10.3 3.9 1.8 18.4A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.6L13.7 3.9a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4M12 17h.01" />
  </svg>
)

const clipIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m21 11-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L15 6" />
  </svg>
)

export function SendReview({
  review,
  saveDraft,
  updated: externallyUpdated = false,
  emailFiles = [],
  chatFiles = [],
  onChangeAttachments,
  chooseMention,
  onEditWording,
  busy,
  disabled,
  cancel,
  back,
  confirm,
}: {
  review: Review
  saveDraft: boolean
  updated?: boolean
  emailFiles?: readonly (File | EmailFileRef)[]
  chatFiles?: readonly EmailFileRef[]
  /** Re-verify this Gmail review with an updated attachment list. */
  onChangeAttachments?: (next: (File | EmailFileRef)[]) => Promise<void>
  chooseMention: (index: number, personId: string) => void
  /** Save edited wording (and optional subject) as a new draft version and re-verify the review. */
  onEditWording?: (next: { text: string; subject?: string }) => Promise<void>
  busy: boolean
  disabled: boolean
  cancel: () => void
  back: () => void
  confirm: () => void
}) {
  const [raw, setRaw] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const [editSubject, setEditSubject] = useState('')
  const [saving, setSaving] = useState(false)
  const [updatingFiles, setUpdatingFiles] = useState(false)
  const [editError, setEditError] = useState('')
  const [attachError, setAttachError] = useState('')
  const [updatedLocally, setUpdatedLocally] = useState(false)
  const updated = externallyUpdated || updatedLocally
  const phone = useMediaQuery('(max-width: 600px)')
  const mentions = review.provider === 'slack' ? review.mentions : undefined
  const unresolved = mentions?.some((mention) => !mention.selected)
  const html = useMemo(() => (mentions?.length ? '' : renderStatic(review.text, chatLinkHref)), [review.text, mentions])
  const app = review.provider === 'gmail' ? 'Gmail' : review.provider === 'beeper' ? review.network : 'Slack'
  const recipient = review.provider === 'gmail' ? addressLabel(review.to) : review.label
  const canEditSubject = review.provider === 'gmail' && !review.replyTo
  const currentSubject = review.provider === 'gmail' ? review.subject : ''
  const working = busy || saving || updatingFiles
  const gmailAttachments = review.provider === 'gmail' ? (review.attachments ?? []) : []
  const missingMention =
    review.provider === 'gmail' && gmailAttachments.length === 0 ? mentionsAttachment(review.text) : null
  const suggestedFile = suggestedChatAttachment(chatFiles, missingMention)

  // Reset editor/attachment errors if the review changes.
  useEffect(() => {
    setEditError('')
    setAttachError('')
  }, [review])

  useDialogTitle(
    'sky · ' +
      (editing ? 'Edit before sending' : saveDraft ? 'Review draft' : 'Review message') +
      ' · ' +
      recipient +
      ' · ' +
      app,
  )

  const startEditing = () => {
    setEditText(review.text)
    setEditSubject(currentSubject)
    setEditError('')
    setRaw(false)
    setEditing(true)
  }

  const changed =
    editText.trim() !== review.text.trim() || (canEditSubject && editSubject.trim() !== currentSubject.trim())
  const canSaveEdit = Boolean(
    onEditWording &&
    !working &&
    editText.trim() &&
    editText.length <= MAX_WRITING_CHARS &&
    (!canEditSubject || saveDraft || editSubject.trim()),
  )

  const saveWording = async () => {
    if (!onEditWording || !canSaveEdit) return
    if (!changed) {
      setEditing(false)
      return
    }
    setSaving(true)
    setEditError('')
    try {
      await onEditWording({
        text: editText.trim(),
        ...(canEditSubject ? { subject: editSubject.trim() } : {}),
      })
      setEditing(false)
      setUpdatedLocally(true)
    } catch (problem) {
      setEditError(problem instanceof Error ? problem.message : 'Sky could not update this draft.')
    } finally {
      setSaving(false)
    }
  }

  const changeAttachments = async (next: (File | EmailFileRef)[]) => {
    if (!onChangeAttachments || working) return
    const problem = emailFileError(next)
    if (problem) {
      setAttachError(problem)
      return
    }
    setUpdatingFiles(true)
    setAttachError('')
    try {
      await onChangeAttachments(next)
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Sky could not update the attachments.')
    } finally {
      setUpdatingFiles(false)
    }
  }

  const totalGmailBytes = gmailAttachments.reduce((sum, file) => sum + file.size, 0)
  const confirmLabel = saveDraft
    ? 'Create draft'
    : review.provider === 'gmail'
      ? `${review.replyTo ? 'Reply in thread' : 'Send via Gmail'}${
          gmailAttachments.length
            ? ` (${gmailAttachments.length} ${gmailAttachments.length === 1 ? 'file' : 'files'})`
            : ''
        }`
      : review.provider === 'slack' && review.thread
        ? 'Reply in thread'
        : `Send via ${app}`

  return (
    <Modal
      opened
      centered
      padding={0}
      size={680}
      fullScreen={phone}
      yOffset="4dvh"
      withCloseButton={!working}
      closeOnEscape={!working && !editing}
      closeOnClickOutside={!working && !editing}
      classNames={{ content: 'sky-send-review', body: 'sky-send-review-body' }}
      title={
        <span className="sky-send-title">
          <ServiceLogo service={app} />{' '}
          {editing ? 'Edit before sending' : saveDraft ? 'Review Slack draft' : 'Review message'}
        </span>
      }
      onClose={() => {
        if (!working) cancel()
      }}
    >
      <div className="sky-send-scroll" tabIndex={0} onClick={onChatLinkClick}>
        <div className="sky-send-address">
          {review.provider === 'beeper' ? (
            <>
              <div>
                <span>To</span> <strong>{review.label}</strong> <small>{review.detail}</small>
              </div>
              <div>
                <span>From</span> {review.sender} · {review.network} via Beeper
              </div>
              {review.reply && (
                <div>
                  <span>Reply to</span> {review.reply.author} · “{review.reply.excerpt}”
                </div>
              )}
              {review.attachment && (
                <div>
                  <span>File</span> {review.attachment.name} · {Math.ceil(review.attachment.size / 1024)} KB
                </div>
              )}
            </>
          ) : review.provider === 'gmail' ? (
            <>
              <div>
                <span>To</span> <strong>{addressLabel(review.to)}</strong>
              </div>
              {!!review.cc?.length && (
                <div>
                  <span>Cc</span> {addressLabel(review.cc)}
                </div>
              )}
              {!!review.bcc?.length && (
                <div>
                  <span>Bcc</span> {addressLabel(review.bcc)}
                </div>
              )}
              <div>
                <span>From</span> {review.account}
              </div>
              <div>
                <span>Subject</span>{' '}
                {editing && canEditSubject ? (
                  <input
                    className="sky-send-subject-edit"
                    type="text"
                    aria-label="Email subject"
                    maxLength={300}
                    disabled={saving}
                    value={editSubject}
                    onChange={(event) => setEditSubject(event.currentTarget.value)}
                  />
                ) : (
                  review.subject
                )}
              </div>
              {review.replyTo && (
                <div>
                  <span>Thread</span>
                  <a
                    href={gmailThreadUrl(review.account, review.replyTo.threadId)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Original email ↗
                  </a>
                </div>
              )}
              <div className="sky-send-row-attach">
                <span>Attachments</span>
                <div className="sky-review-attach-val">
                  {gmailAttachments.length > 0 ? (
                    <>
                      <div className="sky-review-attach-top">
                        <span className="sky-review-attach-summary">
                          <strong>
                            {gmailAttachments.length} {gmailAttachments.length === 1 ? 'file' : 'files'} attached
                          </strong>
                          <span className="sky-review-attach-size"> · {formatAttachmentSize(totalGmailBytes)}</span>
                        </span>
                        {onChangeAttachments && !editing && (
                          <AttachFileMenu
                            label="Add"
                            attached={emailFiles}
                            chatFiles={chatFiles}
                            disabled={working || disabled}
                            onAdd={(added) => void changeAttachments([...emailFiles, ...added])}
                          />
                        )}
                      </div>
                      <div className="sky-attach-chips">
                        {gmailAttachments.map((file, index) => {
                          const matching = emailFiles[index]
                          return (
                            <AttachmentChip
                              key={`${file.name}-${file.size}-${index}`}
                              file={file}
                              localFile={matching instanceof File ? matching : undefined}
                              disabled={working || disabled}
                              onRemove={
                                onChangeAttachments && !editing
                                  ? () => void changeAttachments(emailFiles.filter((_, i) => i !== index))
                                  : undefined
                              }
                            />
                          )
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="sky-review-attach-none">
                      <span
                        className={
                          missingMention ? 'sky-review-none-pill sky-review-none-pill-warn' : 'sky-review-none-pill'
                        }
                      >
                        None
                      </span>
                      {onChangeAttachments && !editing && (
                        <AttachFileMenu
                          label="Attach files"
                          icon="clip"
                          attached={emailFiles}
                          chatFiles={chatFiles}
                          disabled={working || disabled}
                          onAdd={(added) => void changeAttachments([...emailFiles, ...added])}
                        />
                      )}
                    </div>
                  )}
                  {attachError && (
                    <p className="sky-send-editor-error" role="alert">
                      {attachError}
                    </p>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <span>To</span> <strong>{review.label}</strong> <small>{review.targetId}</small>
              </div>
              {review.thread ? (
                <div className="sky-send-parent">
                  <span>Thread</span>
                  <a
                    href={review.thread.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={review.thread.title && review.thread.body ? 'sky-send-parent-structured' : undefined}
                  >
                    {review.thread.title && review.thread.body ? (
                      <>
                        <span className="sky-send-parent-title">{review.thread.title} ↗</span>{' '}
                        <span className="sky-send-parent-body">{review.thread.body}</span>
                      </>
                    ) : (
                      <>“{review.thread.excerpt}” ↗</>
                    )}
                  </a>
                </div>
              ) : (
                <div>
                  <span>Via</span>
                  {review.memberIds
                    ? 'Main group DM'
                    : /^[UW]/.test(review.targetId)
                      ? 'Direct message'
                      : 'Main channel'}
                </div>
              )}
              <div>
                <span>From</span> {review.sender} · {new URL(review.workspace).hostname}{' '}
                <small>{review.senderId}</small>
              </div>
            </>
          )}
        </div>
        {missingMention && !editing && (
          <div className="sky-send-attach-warning" role="alert">
            <div className="sky-send-attach-warning-left">
              <span className="sky-send-attach-warning-icon">{warnIcon}</span>
              <span>
                <strong>No file attached.</strong> Your email mentions{' '}
                {missingMention.kind === 'pdf' ? 'a PDF' : 'an attachment'}, so {recipient} won’t receive any attachment
                unless you add one.
              </span>
            </div>
            {suggestedFile && onChangeAttachments && (
              <button
                type="button"
                className="sky-attach-amber-btn"
                disabled={working || disabled}
                onClick={() => void changeAttachments([suggestedFile])}
              >
                {clipIcon}
                <span>Attach {suggestedFile.name}</span>
              </button>
            )}
          </div>
        )}
        {updated && !editing && (
          <div className="sky-send-updated" role="status">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m5 12 4 4L19 6" />
            </svg>
            <span>Updated · Ready to send</span>
          </div>
        )}
        {editing ? (
          <div
            className="sky-send-editor"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSaveEdit) {
                event.preventDefault()
                event.stopPropagation()
                void saveWording()
              } else if (event.key === 'Escape' && !saving) {
                event.preventDefault()
                event.stopPropagation()
                setEditing(false)
              }
            }}
          >
            <Textarea
              autoFocus
              autosize
              minRows={5}
              maxRows={14}
              maxLength={MAX_WRITING_CHARS}
              aria-label="Edit message before sending"
              disabled={saving}
              value={editText}
              onChange={(event) => setEditText(event.currentTarget.value)}
            />
            <p className="sky-send-editor-note">
              Saving updates this draft and refreshes the verified preview before sending.
            </p>
            {editError && (
              <p className="sky-send-editor-error" role="alert">
                {editError}
              </p>
            )}
          </div>
        ) : mentions?.length ? (
          <SlackMentionPreview text={review.text} mentions={mentions} busy={busy} raw={raw} choose={chooseMention} />
        ) : raw ? (
          <pre className="sky-send-source">{review.text}</pre>
        ) : (
          <RenderedHtml html={html} className="sky-send-message sky-rendered" />
        )}
      </div>
      <div className="sky-dialog-footer sky-send-footer">
        <div className="sky-send-footer-left">
          {!editing && (
            <Button size="sm" onClick={() => setRaw(!raw)}>
              {raw ? 'Formatted' : 'View source'}
            </Button>
          )}
          {onEditWording && !editing && (
            <Button
              size="sm"
              variant="primary-quiet"
              leftSection={editIcon}
              disabled={working || disabled}
              onClick={startEditing}
            >
              Edit wording
            </Button>
          )}
        </div>
        <div className="sky-send-footer-right">
          {editing ? (
            <>
              <Button disabled={saving} onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!canSaveEdit} loading={saving} onClick={() => void saveWording()}>
                Save &amp; re-review
              </Button>
            </>
          ) : (
            <>
              <Button disabled={working} onClick={back}>
                Back
              </Button>
              <Button
                variant="delivery"
                disabled={disabled || unresolved || working}
                loading={working}
                onClick={confirm}
              >
                {confirmLabel}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
