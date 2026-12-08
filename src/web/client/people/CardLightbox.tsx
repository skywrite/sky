import { Button, Modal } from '@mantine/core'

export interface LightboxImage {
  src: string
  label: string
}

export function CardLightbox({ image, onClose }: { image: LightboxImage | null; onClose: () => void }) {
  return (
    <Modal
      opened={Boolean(image)}
      onClose={onClose}
      title={image?.label ?? 'Business card'}
      size="lg"
      centered
      className="sky-people-lightbox-modal"
    >
      {image && (
        <div className="sky-people-lightbox">
          <img src={image.src} alt={image.label} />
          <div className="sky-people-lightbox-actions">
            <Button onClick={onClose}>Close</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
