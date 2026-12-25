import './ImageLightbox.css'
import { Button, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { ConversationImage } from '../../../service/handler/explorer/conversation.ts'
import { mediaRouteFromFileHref } from '../attachments/mediaTypes.ts'

/** The full image inside the modal, keyed by `src` so switching images resets any load error. */
function LightboxStage({ image }: { image: ConversationImage }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="sky-conv-lightbox-stage">
      {failed ? (
        <p className="sky-conv-lightbox-error" role="status">
          This image could not be displayed here. Open the original file to inspect it.
        </p>
      ) : (
        <img src={image.src} alt={image.name} onError={() => setFailed(true)} />
      )}
    </div>
  )
}

/**
 * Full-size viewer for a conversation's images: opens from any thumbnail or
 * inline picture, steps through multiple images with arrows or buttons, and
 * links directly to the original saved file.
 */
export function ImageLightbox({
  images,
  index,
  onChange,
  onClose,
}: {
  images: readonly ConversationImage[]
  index: number | null
  onChange: (next: number) => void
  onClose: () => void
}) {
  const image = index !== null ? (images[index] ?? null) : null
  const multiple = images.length > 1
  const hasPrev = index !== null && index > 0
  const hasNext = index !== null && index < images.length - 1
  const [revealInfo, setRevealInfo] = useState<{ canReveal: boolean; label: string } | null>(null)
  const [revealError, setRevealError] = useState('')

  useEffect(() => {
    setRevealError('')
    if (!image) {
      setRevealInfo(null)
      return
    }
    const metaUrl = mediaRouteFromFileHref('meta', image.href)
    if (!metaUrl) {
      setRevealInfo(null)
      return
    }
    let alive = true
    void fetch(metaUrl)
      .then((r) => (r.ok ? (r.json() as Promise<{ canReveal?: boolean; revealLabel?: string }>) : null))
      .then((data) => {
        if (alive && data?.canReveal) {
          setRevealInfo({ canReveal: true, label: data.revealLabel ?? 'Show in Finder' })
        } else if (alive) {
          setRevealInfo(null)
        }
      })
      .catch(() => {
        if (alive) setRevealInfo(null)
      })
    return () => {
      alive = false
    }
  }, [image?.href]) // eslint-disable-line react-hooks/exhaustive-deps

  const reveal = () => {
    if (!image) return
    const revealUrl = mediaRouteFromFileHref('reveal', image.href)
    if (!revealUrl) return
    setRevealError('')
    void fetch(revealUrl, { method: 'POST' })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string }
          setRevealError(body.message ?? 'Could not reveal file.')
        }
      })
      .catch(() => setRevealError('Could not reach Sky to reveal this file.'))
  }

  useEffect(() => {
    if (index === null || !multiple) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault()
        onChange(index - 1)
      } else if (event.key === 'ArrowRight' && index < images.length - 1) {
        event.preventDefault()
        onChange(index + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [index, images.length, multiple, onChange])

  return (
    <Modal
      opened={image !== null}
      onClose={onClose}
      title={image?.name ?? 'Image'}
      size="auto"
      centered
      className="sky-conv-lightbox-modal"
    >
      {image && (
        <div className="sky-conv-lightbox">
          <LightboxStage key={image.src} image={image} />
          {revealError ? (
            <p role="alert" style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--sky-action-danger)' }}>
              {revealError}
            </p>
          ) : null}
          <div className="sky-conv-lightbox-actions">
            {multiple && index !== null && (
              <div className="sky-conv-lightbox-nav">
                <Button size="sm" disabled={!hasPrev} onClick={() => onChange(index - 1)}>
                  Previous
                </Button>
                <span className="sky-conv-lightbox-count">
                  {index + 1} of {images.length}
                </span>
                <Button size="sm" disabled={!hasNext} onClick={() => onChange(index + 1)}>
                  Next
                </Button>
              </div>
            )}
            <div className="sky-conv-lightbox-buttons">
              {revealInfo?.canReveal ? (
                <Button size="sm" onClick={reveal}>
                  {revealInfo.label}
                </Button>
              ) : null}
              <Button
                component="a"
                variant="primary-quiet"
                size="sm"
                href={image.href}
                target="_blank"
                rel="noreferrer"
              >
                Open original
              </Button>
              <Button size="sm" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
