import { useState } from 'react'
import { emailFileError, mentionsAttachment, type EmailFileRef } from '#lib/messaging/emailFiles.ts'
import { AttachFileMenu } from './AttachFileMenu.tsx'
import { AttachmentChip, formatAttachmentSize } from './AttachmentChip.tsx'
import './DraftAttachmentsBar.css'

const clipIcon = (
  <svg
    width="15"
    height="15"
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

const warnIcon = (
  <svg
    width="15"
    height="15"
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

/** Pick the best matching file from this chat when the draft mentions a PDF or attachment. */
export function suggestedChatAttachment(
  chatFiles: readonly EmailFileRef[],
  mention: { kind: 'pdf' | 'file' } | null,
): EmailFileRef | undefined {
  if (!mention || !chatFiles.length) return undefined
  if (mention.kind === 'pdf') {
    const pdf = chatFiles.findLast((file) => /\.pdf$/i.test(file.name))
    if (pdf) return pdf
  }
  return chatFiles.at(-1)
}

/** Visible attachments strip (or missing-attachment safeguard) rendered inside email draft cards. */
export function DraftAttachmentsBar({
  files,
  chatFiles,
  bodyText,
  replying,
  disabled = false,
  onChange,
}: {
  files: readonly (File | EmailFileRef)[]
  chatFiles: readonly EmailFileRef[]
  bodyText: string
  replying: boolean
  disabled?: boolean
  onChange: (next: (File | EmailFileRef)[]) => void
}) {
  const [error, setError] = useState('')
  const mention = files.length === 0 ? mentionsAttachment(bodyText) : null

  const apply = (next: (File | EmailFileRef)[]) => {
    const problem = emailFileError(next)
    setError(problem ?? '')
    if (!problem) onChange(next)
  }

  if (files.length === 0) {
    if (!mention) return null
    const suggested = suggestedChatAttachment(chatFiles, mention)
    return (
      <div
        className="sky-draft-attachments sky-draft-attachments-missing"
        role="region"
        aria-label="Missing attachment"
      >
        <div className="sky-draft-attachments-top">
          <span className="sky-draft-attachments-label">
            {warnIcon}
            <span>No file attached · Draft mentions {mention.kind === 'pdf' ? 'a PDF' : 'an attachment'}</span>
          </span>
          <div className="sky-draft-attachments-actions">
            {suggested && (
              <button
                type="button"
                className="sky-attach-amber-btn"
                disabled={disabled}
                onClick={() => apply([suggested])}
              >
                {clipIcon}
                <span>Attach {suggested.name}</span>
              </button>
            )}
            <AttachFileMenu
              label={suggested ? 'Other file' : 'Attach file'}
              variant="subtle"
              attached={files}
              chatFiles={chatFiles}
              disabled={disabled}
              onAdd={(added) => apply([...files, ...added])}
            />
          </div>
        </div>
        {error && (
          <p className="sky-draft-attachments-error" role="alert">
            {error}
          </p>
        )}
      </div>
    )
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
  return (
    <div className="sky-draft-attachments" role="region" aria-label="Email attachments">
      <div className="sky-draft-attachments-top">
        <span className="sky-draft-attachments-label">
          {clipIcon}
          <span>
            {files.length} {files.length === 1 ? 'attachment' : 'attachments'}
          </span>
          <span className="sky-draft-attachments-size">· {formatAttachmentSize(totalBytes)}</span>
          <span className="sky-draft-attachments-size sky-draft-attachments-will-send">
            · will send with this {replying ? 'reply' : 'email'}
          </span>
        </span>
        <AttachFileMenu
          label="Attach"
          attached={files}
          chatFiles={chatFiles}
          disabled={disabled}
          onAdd={(added) => apply([...files, ...added])}
        />
      </div>
      <div className="sky-attach-chips">
        {files.map((file, index) => (
          <AttachmentChip
            key={'key' in file ? file.key : `${file.name}-${file.size}-${index}`}
            file={{ name: file.name, size: file.size, url: 'url' in file ? file.url : undefined }}
            localFile={file instanceof File ? file : undefined}
            disabled={disabled}
            onRemove={() => apply(files.filter((_, i) => i !== index))}
          />
        ))}
      </div>
      {error && (
        <p className="sky-draft-attachments-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
