import './ImageStrip.css'
import { useState } from 'react'
import type { ConversationImage } from '../../../service/handler/explorer/conversation.ts'

/** One clickable image thumbnail; falls back to a plain file link if the image cannot load. */
function ImageThumb({ image, onOpen }: { image: ConversationImage; onOpen: (image: ConversationImage) => void }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <a className="sky-conv-img-fallback" href={image.href} target="_blank" rel="noreferrer">
        {image.name}
      </a>
    )
  }
  return (
    <button
      type="button"
      className="sky-conv-thumb"
      onClick={() => onOpen(image)}
      aria-label={`View ${image.name}`}
      title={image.name}
    >
      <img src={image.src} alt={image.name} loading="lazy" onError={() => setFailed(true)} />
    </button>
  )
}

/** A row of clickable image thumbnails attached to a message or day. */
export function ImageStrip({
  images,
  onOpen,
}: {
  images: readonly ConversationImage[]
  onOpen: (image: ConversationImage) => void
}) {
  if (images.length === 0) return null
  return (
    <div className="sky-conv-images" data-count={images.length > 1 ? 'many' : 'one'}>
      {images.map((image) => (
        <ImageThumb key={image.src} image={image} onOpen={onOpen} />
      ))}
    </div>
  )
}
