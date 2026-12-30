import { useEffect, useState } from 'react'
import type { EmailFileInfo } from '#lib/messaging/emailFiles.ts'

export function formatAttachmentSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return 'FILE'
  return name.slice(dot + 1, dot + 6).toUpperCase()
}

function badgeTone(ext: string): 'pdf' | 'sheet' | 'default' {
  if (ext === 'PDF') return 'pdf'
  if (ext === 'CSV' || ext === 'XLSX' || ext === 'XLS') return 'sheet'
  return 'default'
}

export function AttachmentChip({
  file,
  localFile,
  disabled = false,
  onRemove,
}: {
  file: EmailFileInfo
  /** Local browser File, when uploaded directly from disk, so it can also open in a new tab. */
  localFile?: File
  disabled?: boolean
  onRemove?: () => void
}) {
  const [blobUrl, setBlobUrl] = useState<string>()
  useEffect(() => {
    if (!localFile || file.url) {
      setBlobUrl(undefined)
      return
    }
    const created = URL.createObjectURL(localFile)
    setBlobUrl(created)
    return () => URL.revokeObjectURL(created)
  }, [localFile, file.url])

  const ext = fileExtension(file.name)
  const tone = badgeTone(ext)
  const href = file.url ?? blobUrl
  const subline = `${ext} · ${formatAttachmentSize(file.size)}${href ? ' · Open ↗' : ''}`

  const content = (
    <>
      <span className={`sky-attach-badge sky-attach-badge-${tone}`} aria-hidden="true">
        {ext}
      </span>
      <span className="sky-attach-chip-meta">
        <span className="sky-attach-chip-name sky-chat-file-name" title={file.name}>
          {file.name}
        </span>
        <span className="sky-attach-chip-sub">{subline}</span>
      </span>
    </>
  )

  return (
    <div className="sky-attach-chip">
      {href ? (
        <a
          className="sky-attach-chip-open"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open ${file.name}`}
        >
          {content}
        </a>
      ) : (
        <span className="sky-attach-chip-static">{content}</span>
      )}
      {onRemove && (
        <button
          type="button"
          className="sky-attach-chip-remove"
          disabled={disabled}
          aria-label={`Remove ${file.name}`}
          title={`Remove ${file.name}`}
          onClick={onRemove}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  )
}
