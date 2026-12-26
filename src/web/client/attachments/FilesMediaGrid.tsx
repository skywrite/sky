import './FilesMediaGrid.css'
import { Button, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import { placeHref } from '../../../service/handler/places/types.ts'
import type { Resolved } from '../frontmatter/complete.ts'
import type { AttachmentEntry } from '../frontmatter/model.ts'
import { hrefOf } from '../frontmatter/rows.tsx'
import {
  attachmentFileHref,
  attachmentMetaHref,
  attachmentThumbHref,
  formatDuration,
  isVideoName,
  isVisualMediaName,
} from './mediaTypes.ts'
import { useMediaRevisions } from './useMediaRevisions.ts'

function MediaThumbTile({
  docPath,
  entry,
  spanFull,
  isInline,
  editable,
  resolved,
  onOpen,
  onRemove,
}: {
  docPath: string
  entry: AttachmentEntry
  spanFull: boolean
  isInline: boolean
  editable: boolean
  resolved: Record<string, Resolved | null>
  onOpen: () => void
  onRemove: () => void
}) {
  const isVideo = isVideoName(entry.file)
  const [thumbFailed, setThumbFailed] = useState(false)
  const [duration, setDuration] = useState<string>('')
  // A photo cropped or rotated in the viewer keeps its name; this brings its new picture in.
  useMediaRevisions()
  const thumbSrc = attachmentThumbHref(docPath, entry.file, spanFull ? 720 : 420)

  useEffect(() => {
    setThumbFailed(false)
  }, [thumbSrc])

  useEffect(() => {
    if (!isVideo) return
    let alive = true
    void fetch(attachmentMetaHref(docPath, entry.file))
      .then((r) => (r.ok ? (r.json() as Promise<{ durationSeconds?: number }>) : null))
      .then((meta) => {
        if (alive && meta?.durationSeconds != null) setDuration(formatDuration(meta.durationSeconds))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [docPath, entry.file, isVideo])

  return (
    <figure className="sky-files-media-card" data-file={entry.file} data-span={spanFull ? 'full' : 'half'}>
      <button
        type="button"
        className="sky-files-thumb-btn"
        onClick={onOpen}
        aria-label={`Open ${entry.file} in viewer`}
      >
        {thumbFailed ? (
          <span className="sky-files-thumb-fallback">
            <span>{isVideo ? 'Video' : 'Photo'}</span>
          </span>
        ) : (
          <img src={thumbSrc} alt={entry.caption || entry.file} loading="lazy" onError={() => setThumbFailed(true)} />
        )}
        {isVideo && (
          <span className="sky-files-play" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5-11-6.5Z" />
            </svg>
          </span>
        )}
        {isInline && (
          <span className="sky-files-badge" data-pos="tl">
            Inline
          </span>
        )}
        {isVideo && duration && (
          <span className="sky-files-badge" data-pos="br">
            {duration}
          </span>
        )}
      </button>
      {editable && (
        <button
          type="button"
          className="sky-files-tile-remove"
          aria-label={`Remove ${entry.file}`}
          title="Remove from document"
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
        >
          ×
        </button>
      )}
      <div className="sky-files-media-meta">
        <button type="button" className="sky-files-media-name" title={entry.file} onClick={onOpen}>
          {entry.file.split('/').pop() ?? entry.file}
        </button>
        {entry.rel.length > 0 ? (
          <div className="sky-files-media-people">
            {entry.rel.map((name) => {
              const hit = resolved[name]
              const isPlaceRef = /^places\//i.test(name)
              const linkHref = isPlaceRef ? placeHref(name) : hit ? hrefOf(hit.path) : null
              const label = hit?.label ?? name
              return linkHref ? (
                <a key={name} className="sky-files-person-pill" href={linkHref}>
                  {label}
                </a>
              ) : (
                <span key={name} className="sky-files-person-pill">
                  {label}
                </span>
              )
            })}
          </div>
        ) : null}
      </div>
    </figure>
  )
}

function MessageMediaRow({
  docPath,
  entry,
  editable,
  onOpen,
  onRemove,
}: {
  docPath: string
  entry: AttachmentEntry
  editable: boolean
  onOpen: () => void
  onRemove: () => void
}) {
  const isVideo = isVideoName(entry.file)
  const [thumbFailed, setThumbFailed] = useState(false)
  const thumbSrc = attachmentThumbHref(docPath, entry.file, 120)
  const displayName = entry.file.split('/').pop() ?? entry.file

  return (
    <div className="sky-files-message-row" data-file={entry.file} data-origin="message">
      <button
        type="button"
        className="sky-files-message-btn"
        title={entry.file}
        aria-label={`Open ${displayName} pulled in from message`}
        onClick={onOpen}
      >
        {thumbFailed ? (
          <span className="sky-files-message-thumb">{isVideo ? 'VID' : 'IMG'}</span>
        ) : (
          <img
            className="sky-files-message-thumb"
            src={thumbSrc}
            alt={displayName}
            loading="lazy"
            onError={() => setThumbFailed(true)}
          />
        )}
        <span className="sky-files-message-text">
          <span className="sky-files-message-name">{displayName}</span>
          <span className="sky-files-message-tag">From message</span>
        </span>
      </button>
      {editable ? (
        <button type="button" className="sky-files-other-remove" aria-label={`Remove ${entry.file}`} onClick={onRemove}>
          ×
        </button>
      ) : null}
    </div>
  )
}

/**
 * Renders a document's attachments under Files in the Details rail:
 * - On regular documents, photos & videos appear as clickable thumbnails with filenames underneath.
 * - On archived message captures (`actions/messages/*.md`), pulled-in message images render as compact
 *   "From message" rows so they are clearly distinguished from photos dragged onto a Markdown Files section.
 * - Non-visual files (PDFs, audio, docs) render cleanly beside them as file links.
 */
export function FilesMediaGrid({
  docPath,
  entries,
  inlineFiles,
  isMessageDoc = false,
  editable,
  resolved,
  onOpenViewer,
  onRemoveAttachment,
}: {
  docPath: string
  entries: readonly AttachmentEntry[]
  inlineFiles?: ReadonlySet<string>
  /** True for archived message captures (Slack/Email/Signal/iMessage under `actions/messages/`). */
  isMessageDoc?: boolean
  editable: boolean
  resolved: Record<string, Resolved | null>
  onOpenViewer: (file: string) => void
  onRemoveAttachment: (file: string) => void
}) {
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const visual = entries.filter((e) => isVisualMediaName(e.file))
  const others = entries.filter((e) => !isVisualMediaName(e.file))

  const requestRemove = (file: string) => {
    if (inlineFiles?.has(file)) {
      setConfirmRemove(file)
      return
    }
    onRemoveAttachment(file)
  }

  return (
    <>
      {isMessageDoc && visual.length > 0 ? (
        <>
          <p className="sky-files-origin-note">Pulled in from this message (inline archive).</p>
          <div className="sky-files-message-list" data-origin="message">
            {visual.map((entry) => (
              <MessageMediaRow
                key={entry.file}
                docPath={docPath}
                entry={entry}
                editable={editable}
                onOpen={() => onOpenViewer(entry.file)}
                onRemove={() => requestRemove(entry.file)}
              />
            ))}
          </div>
        </>
      ) : visual.length > 0 ? (
        <div className="sky-files-media-grid" data-count={visual.length}>
          {visual.map((entry, idx) => {
            const spanFull = visual.length === 1 || (visual.length % 2 === 1 && idx === visual.length - 1)
            return (
              <MediaThumbTile
                key={entry.file}
                docPath={docPath}
                entry={entry}
                spanFull={spanFull}
                isInline={Boolean(inlineFiles?.has(entry.file))}
                editable={editable}
                resolved={resolved}
                onOpen={() => onOpenViewer(entry.file)}
                onRemove={() => requestRemove(entry.file)}
              />
            )
          })}
        </div>
      ) : null}

      {others.length > 0 ? (
        <div className="sky-files-other-list">
          {others.map((entry) => (
            <span key={entry.file} className="sky-files-other-chip">
              <a
                className="sky-prop-chip file"
                href={attachmentFileHref(docPath, entry.file)}
                target="_blank"
                rel="noreferrer"
              >
                {entry.file}
              </a>
              {editable ? (
                <button
                  type="button"
                  className="sky-files-other-remove"
                  aria-label={`Remove ${entry.file}`}
                  onClick={() => requestRemove(entry.file)}
                >
                  ×
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      <Modal
        opened={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        title={confirmRemove ? `Remove ${confirmRemove} from this document?` : 'Remove attachment'}
        centered
      >
        <div className="sky-confirm">
          <p style={{ margin: 0, color: 'var(--sky-text-2)' }}>
            This photo is currently referenced in the document body. Unlisting it removes its attachment metadata
            (caption and links) from frontmatter, while keeping the file bytes safely on disk. To delete the file
            itself, move it to Trash from the day’s Files page.
          </p>
          <div className="sky-dialog-actions">
            <Button variant="secondary" onClick={() => setConfirmRemove(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const target = confirmRemove
                setConfirmRemove(null)
                if (target) onRemoveAttachment(target)
              }}
            >
              Remove from document
            </Button>
          </div>
        </div>
      </Modal>
    </>
  )
}
