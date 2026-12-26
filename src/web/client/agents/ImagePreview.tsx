import { Button, Modal } from '@mantine/core'
import { type ReactNode, useState } from 'react'
import type { Picture } from './pictures.ts'
import './ImagePreview.css'

interface Props {
  picture: Omit<Picture, 'download'> & { download?: string }
  children: ReactNode
  className: string
  label?: string
}

export function ImagePreview({ picture, children, className, label }: Props) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const { title, src, download } = picture
  return (
    <>
      <button
        type="button"
        className={className}
        aria-haspopup="dialog"
        aria-label={label}
        title={label ?? title}
        onClick={() => {
          setFailed(false)
          setOpen(true)
        }}
      >
        {children}
      </button>
      <Modal opened={open} onClose={() => setOpen(false)} title={title} centered size="xl">
        {failed ? (
          <p role="alert">
            Couldn’t load “{title}”. Check the connection and{' '}
            <Button onClick={() => setFailed(false)}>Try again</Button>
          </p>
        ) : (
          <div className="sky-agent-image-preview">
            <img src={src} alt={title} onError={() => setFailed(true)} />
            {download && (
              <Button component="a" variant="primary" href={src} download={download}>
                Download PNG
              </Button>
            )}
          </div>
        )}
      </Modal>
    </>
  )
}
