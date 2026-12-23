import { Button, Modal } from '@mantine/core'
import { type CSSProperties, useEffect, useLayoutEffect, useState } from 'react'
import { useNarrowLayout } from '../../shell/useNarrowLayout.ts'
import { pagesOf, type ReferenceItem } from './items.ts'
import './LargeView.css'

/** One reference file as large as the window allows, with every page of it underneath. */
export function LargeView({
  item,
  startAt,
  onClose,
  onStart,
}: {
  item: ReferenceItem | null
  /** The page its picture was showing when it was pressed */
  startAt: number
  onClose: () => void
  /** Open a new chat with it attached */
  onStart: (item: ReferenceItem) => void
}) {
  const narrow = useNarrowLayout()
  // The picture stays while the dialog fades out.
  const [shown, setShown] = useState(item)
  const [at, setAt] = useState(startAt)
  const id = item?.id
  useEffect(() => {
    if (!item) return
    setShown(item)
    setAt(startAt)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a list read again must not turn the page back
  }, [id, startAt])
  const pages = shown ? pagesOf(shown) : []
  const page = pages[Math.min(at, pages.length - 1)]
  const many = pages.length > 1
  // The widest page sets the shape, so the window keeps its size from page to page. It is as wide as that
  // picture and its own padding (34px a side): the name, the picture, the pages and the button share one edge.
  const ratio = Math.max(0.1, ...pages.map((each) => each.ratio))
  const tall = ratio < 1.2
  const size = tall ? '760px' : `min(1080px, max(520px, (90dvh - 262px) * ${ratio} + 68px))`
  // The pages on either side are ready before they are asked for.
  const [before, after] = many ? [pages[(at - 1 + pages.length) % pages.length], pages[(at + 1) % pages.length]] : []
  useEffect(() => {
    if (id) for (const each of [before, after]) if (each) new Image().src = each.large
  }, [id, before?.large, after?.large])
  // Before the pages are painted, so the first arrow key is never missed.
  useLayoutEffect(() => {
    if (!id || !many) return
    const keys = (event: KeyboardEvent) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      if (step) setAt((now) => (now + step + pages.length) % pages.length)
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [id, many, pages.length])

  return (
    <Modal
      opened={Boolean(item)}
      onClose={onClose}
      title={shown?.title}
      size={`calc(${size})`}
      fullScreen={narrow}
      closeButtonProps={{ 'aria-label': 'Close' }}
    >
      {shown && page && (
        <div className="sky-ref-open" style={{ '--ratio': ratio } as CSSProperties}>
          <div className="sky-ref-stage" data-tall={tall || undefined}>
            {many ? (
              <button type="button" aria-label="Next page" onClick={() => setAt((at + 1) % pages.length)}>
                <img src={page.large} alt={`${shown.title}, page ${at + 1} of ${pages.length}`} />
              </button>
            ) : (
              <img src={page.large} alt={shown.title} />
            )}
          </div>
          {many && (
            <div className="sky-ref-strip" role="group" aria-label="Pages">
              {pages.map((each, index) => (
                <button
                  key={each.small}
                  type="button"
                  aria-label={`Page ${index + 1}`}
                  aria-pressed={index === at}
                  onClick={() => setAt(index)}
                >
                  <img src={each.small} alt="" />
                </button>
              ))}
            </div>
          )}
          {shown.usable && (
            <div className="sky-ref-open-acts">
              <Button variant="primary" onClick={() => onStart(shown)} data-autofocus>
                Start something new
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
