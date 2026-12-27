import { useState, type MouseEvent } from 'react'
import { type FocusRegion, useSkyView } from './context.ts'

export interface PhotoFocusProps {
  photoId: string
  alt?: string
  caption?: string
  highlight?: FocusRegion
  selectable?: boolean
  onFocusChange?: (region: FocusRegion) => void
  aspectRatio?: string
}

export function PhotoFocus({
  photoId,
  alt,
  caption,
  highlight,
  selectable = false,
  onFocusChange,
  aspectRatio = '4 / 3',
}: PhotoFocusProps) {
  const { photos } = useSkyView()
  const [zoomed, setZoomed] = useState(false)
  const photo = photos[photoId]

  if (!photo) {
    return (
      <div className="sky-vk-photo-missing" style={{ aspectRatio }}>
        <span>Photo unavailable ({photoId})</span>
      </div>
    )
  }

  const label = alt ?? photo.alt ?? 'Reference photo'

  const handleStageClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!selectable || !onFocusChange) {
      setZoomed(true)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const xPct = Math.round(((event.clientX - rect.left) / rect.width) * 100)
    const yPct = Math.round(((event.clientY - rect.top) / rect.height) * 100)
    const w = highlight?.w ?? 34
    const h = highlight?.h ?? 30
    onFocusChange({
      x: Math.max(4, Math.min(100 - w - 4, Math.round(xPct - w / 2))),
      y: Math.max(4, Math.min(100 - h - 4, Math.round(yPct - h / 2))),
      w,
      h,
      label: highlight?.label ?? 'Selected detail',
    })
  }

  return (
    <figure className="sky-vk-photo-wrap">
      <div
        className="sky-vk-photo-stage"
        data-selectable={selectable || undefined}
        style={{ aspectRatio }}
        onClick={handleStageClick}
        title={selectable ? 'Click on the photo to mark the item you meant' : 'Click to enlarge photo'}
      >
        <img src={photo.src} alt={label} />
        {highlight && (
          <div
            className="sky-vk-focus-box"
            style={{
              left: `${highlight.x}%`,
              top: `${highlight.y}%`,
              width: `${highlight.w}%`,
              height: `${highlight.h}%`,
            }}
          >
            {highlight.label && <span className="sky-vk-focus-pill">{highlight.label}</span>}
          </div>
        )}
        <button
          type="button"
          className="sky-vk-zoom-btn"
          onClick={(event) => {
            event.stopPropagation()
            setZoomed(true)
          }}
          aria-label={`Enlarge ${label}`}
        >
          Zoom
        </button>
      </div>
      {caption && <figcaption className="sky-vk-photo-cap">{caption}</figcaption>}

      {zoomed && (
        <div
          className="sky-vk-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={label}
          onClick={() => setZoomed(false)}
        >
          <div className="sky-vk-lightbox-inner" onClick={(event) => event.stopPropagation()}>
            <img src={photo.src} alt={label} />
            <button type="button" className="sky-vk-lightbox-close" onClick={() => setZoomed(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </figure>
  )
}
