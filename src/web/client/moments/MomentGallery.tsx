import './MomentGallery.css'
import { Button } from '@mantine/core'
import { type DragEvent, type MouseEvent, useEffect, useRef, useState } from 'react'
import { placeHref } from '../../../service/handler/places/types.ts'
import { attachmentMetaHref, attachmentThumbHref, formatDuration, isVideoName } from '../attachments/mediaTypes.ts'
import { useMediaRevisions } from '../attachments/useMediaRevisions.ts'
import type { Resolved } from '../frontmatter/complete.ts'
import type { AttachmentEntry } from '../frontmatter/model.ts'
import { hrefOf } from '../frontmatter/rows.tsx'
import { inPlace } from '../shell/inPlace.ts'

const MEDIA_ACCEPT = 'image/*,video/*,.heic,.heif,.avif,.tif,.tiff,.mov,.mp4,.m4v,.webm,.mkv'

function GalleryCard({
  docPath,
  entry,
  hero,
  resolved,
  onOpen,
  onRemove,
  onNavigate,
}: {
  docPath: string
  entry: AttachmentEntry
  hero: boolean
  resolved: Record<string, Resolved | null>
  onOpen: () => void
  onRemove: () => void
  onNavigate?: (href: string) => void
}) {
  const isVideo = isVideoName(entry.file)
  const [failed, setFailed] = useState(false)
  const [duration, setDuration] = useState('')
  // A photo cropped or rotated in the viewer keeps its name; this brings its new picture in.
  useMediaRevisions()
  const thumbSrc = attachmentThumbHref(docPath, entry.file, hero ? 1200 : 640)

  useEffect(() => {
    setFailed(false)
  }, [thumbSrc])

  useEffect(() => {
    if (!isVideo) return
    let alive = true
    void fetch(attachmentMetaHref(docPath, entry.file))
      .then((res) => (res.ok ? (res.json() as Promise<{ durationSeconds?: number }>) : null))
      .then((meta) => {
        if (alive && meta?.durationSeconds != null) setDuration(formatDuration(meta.durationSeconds))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [docPath, entry.file, isVideo])

  const displayName = entry.file.split('/').pop() ?? entry.file

  return (
    <figure className="sky-moment-card" data-file={entry.file}>
      <button type="button" className="sky-moment-thumb" aria-label={`Open ${displayName} in viewer`} onClick={onOpen}>
        {failed ? (
          <span className="sky-moment-thumb-fallback">
            <span>{isVideo ? 'Video' : 'Photo'}</span>
            <span>{displayName}</span>
          </span>
        ) : (
          <img src={thumbSrc} alt={entry.caption || displayName} loading="lazy" onError={() => setFailed(true)} />
        )}
        {isVideo ? (
          <span className="sky-moment-play" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5-11-6.5Z" />
            </svg>
          </span>
        ) : null}
        {isVideo && duration ? <span className="sky-moment-duration">{duration}</span> : null}
      </button>
      <button
        type="button"
        className="sky-moment-card-remove"
        aria-label={`Remove ${displayName}`}
        title="Remove from moment"
        onClick={(event) => {
          event.stopPropagation()
          onRemove()
        }}
      >
        ×
      </button>
      <figcaption className="sky-moment-card-foot">
        {entry.caption.trim() ? <p className="sky-moment-card-caption">{entry.caption}</p> : null}
        <button type="button" className="sky-moment-card-name" title={entry.file} onClick={onOpen}>
          {displayName}
        </button>
        {entry.rel.length > 0 ? (
          <div className="sky-moment-card-pills">
            {entry.rel.map((name) => {
              const hit = resolved[name]
              const isPlace = /^places\//i.test(name)
              const link = isPlace ? placeHref(name) : hit ? hrefOf(hit.path) : null
              const label = hit?.label ?? name
              return link ? (
                <a
                  key={name}
                  className="sky-moment-card-pill"
                  href={link}
                  onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                    if (!onNavigate) return
                    inPlace(event, () => onNavigate(link))
                  }}
                >
                  {label}
                </a>
              ) : (
                <span key={name} className="sky-moment-card-pill">
                  {label}
                </span>
              )
            })}
          </div>
        ) : null}
      </figcaption>
    </figure>
  )
}

export function MomentGallery({
  docPath,
  items,
  resolved,
  busy,
  statusLine,
  canUndoAttach,
  onAddFiles,
  onOpenFile,
  onRemoveFile,
  onUndoAttach,
  onNavigate,
}: {
  docPath: string | null
  items: readonly AttachmentEntry[]
  resolved: Record<string, Resolved | null>
  busy: string | null
  statusLine: string | null
  canUndoAttach: boolean
  onAddFiles: (files: File[]) => void
  onOpenFile: (file: string) => void
  onRemoveFile: (file: string) => void
  onUndoAttach: () => void
  onNavigate?: (href: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(0)

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  const onDragEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    setOver((n) => n + 1)
  }
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
  }
  const onDragLeave = (event: DragEvent) => {
    if (!hasFiles(event)) return
    setOver((n) => Math.max(0, n - 1))
  }
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    setOver(0)
    const dropped = Array.from(event.dataTransfer.files)
    if (dropped.length > 0) onAddFiles(dropped)
  }

  const countMode = items.length === 1 ? '1' : items.length === 2 ? '2' : 'many'

  return (
    <section
      className="sky-moment-gallery"
      aria-label="Photos and videos"
      data-over={over > 0 ? 'true' : undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={MEDIA_ACCEPT}
        hidden
        onChange={(event) => {
          const picked = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (picked.length > 0) onAddFiles(picked)
        }}
      />

      {items.length === 0 || !docPath ? (
        <div className="sky-moment-drop-empty">
          <span className="sky-moment-drop-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <rect x="3" y="5" width="18" height="14" rx="2.5" />
              <circle cx="8.5" cy="10" r="1.5" />
              <path d="m21 15-4.5-4.5a1.5 1.5 0 0 0-2.1 0L7 18" />
            </svg>
          </span>
          <span className="sky-moment-drop-line">
            Drop photos or short videos here, or{' '}
            <button type="button" className="sky-moment-choose" onClick={() => inputRef.current?.click()}>
              choose files…
            </button>
          </span>
          <span className="sky-moment-drop-hint">
            EXIF time, GPS place, captions, and face recognition work right from here.
          </span>
        </div>
      ) : (
        <>
          <div className="sky-moment-gallery-head">
            <span className="sky-moment-gallery-count">
              {items.length} {items.length === 1 ? 'photo or clip' : 'photos & clips'}
            </span>
            <Button
              size="compact-xs"
              variant="secondary"
              disabled={Boolean(busy)}
              onClick={() => inputRef.current?.click()}
            >
              Add photos
            </Button>
          </div>
          <div className="sky-moment-grid" data-count={countMode}>
            {items.map((entry) => (
              <GalleryCard
                key={entry.file}
                docPath={docPath}
                entry={entry}
                hero={items.length === 1}
                resolved={resolved}
                onOpen={() => onOpenFile(entry.file)}
                onRemove={() => onRemoveFile(entry.file)}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        </>
      )}

      {busy ? (
        <div className="sky-moment-busy" role="status">
          {busy}
        </div>
      ) : null}

      {statusLine && !busy ? (
        <div className="sky-moment-attached" role="status">
          <span>{statusLine}</span>
          {canUndoAttach ? (
            <Button size="compact-xs" variant="subtle" onClick={onUndoAttach}>
              Undo
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
