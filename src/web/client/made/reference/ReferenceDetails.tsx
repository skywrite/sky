import { Button } from '@mantine/core'
import { type CSSProperties, useEffect, useState } from 'react'
import { inPlace } from '../../shell/inPlace.ts'
import { referenceApi } from './api.ts'
import { pagesOf, type ReferenceItem, shapeOf } from './items.ts'
import { SubjectMenu } from './SubjectMenu.tsx'
import { useFlip } from './useFlip.ts'
import './ReferenceDetails.css'

/**
 * One reference file in the side panel, laid out like a made thing's: a look at it, what to do with
 * it, and where it is kept.
 */
export function ReferenceDetails({
  item,
  startAt,
  subjects,
  finder,
  navigate,
  onLarge,
  onStart,
  onMove,
  onRemove,
}: {
  item: ReferenceItem
  /** The page its picture was showing when it was pressed */
  startAt: number
  /** Every subject there is */
  subjects: string[]
  /** This screen is on the Mac itself: it can show a file in the Finder */
  finder: boolean
  navigate: (to: string) => void
  /** See it large, at this page */
  onLarge: (page: number) => void
  /** Open a new chat with it attached */
  onStart: () => void
  /** Put it under another subject */
  onMove: (subject: string) => void
  onRemove: () => void
}) {
  const [rest, setRest] = useState(startAt)
  const [trouble, setTrouble] = useState('')
  useEffect(() => setRest(startAt), [item.id, startAt])
  useEffect(() => setTrouble(''), [item.id])
  const pages = pagesOf(item)
  const { at, handlers, now } = useFlip(pages.length)
  const showing = Math.min(at ?? rest, Math.max(0, pages.length - 1))
  const page = pages[showing]
  // The first page sets the shape, so nothing under the picture moves while pages of another shape go by.
  const ratio = pages[0]?.ratio ?? 0
  const drawn = item.pictures?.at
  // Flipping reaches every page at once, so they are fetched ahead of the pointer.
  useEffect(() => {
    if (window.matchMedia('(hover: hover)').matches) for (const each of pagesOf(item)) new Image().src = each.small
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the pictures are the same until their address changes
  }, [drawn])

  const reveal = () => {
    setTrouble('')
    referenceApi(`/reveal/${encodeURIComponent(item.id)}`, {}).catch((problem: Error) => setTrouble(problem.message))
  }
  const { how, label } = item.open
  // Each picture of a set is a file of its own: the one in view is the one that opens.
  const href = item.open.each && showing > 0 ? `${item.open.href}?n=${showing}` : item.open.href
  const onMac = how === 'page' || how === 'file'
  return (
    <>
      {page ? (
        <button
          type="button"
          className="sky-ref-look"
          data-tall={ratio < 1.2 || undefined}
          aria-label="See it large"
          title="See it large"
          onClick={() => onLarge(now() ?? rest)}
          {...handlers}
        >
          <img src={page.small} alt="" draggable={false} style={{ aspectRatio: ratio }} />
        </button>
      ) : (
        <div className="sky-ref-look" data-tall={shapeOf(item) < 1.2 || undefined}>
          <span className="sky-ref-paper" style={{ '--ratio': shapeOf(item) } as CSSProperties}>
            <b>{item.title}</b>
            {item.kind}
          </span>
        </div>
      )}
      {pages.length > 1 && (
        <span className="sky-ref-ticks" aria-hidden="true" data-on>
          {pages.map((each, index) => (
            <i key={each.small} data-now={index === showing || undefined} />
          ))}
        </span>
      )}
      <h2 className="sky-made-rail-title">{item.title}</h2>
      <SubjectMenu subject={item.subject} subjects={subjects} onMove={onMove} />
      {item.usable && (
        <div className="sky-made-acts">
          <Button variant="primary" size="sm" onClick={onStart}>
            Start something new
          </Button>
          {how === 'file' && finder ? (
            <Button size="sm" onClick={reveal}>
              Show in Finder
            </Button>
          ) : how === 'note' ? (
            <Button component="a" size="sm" href={href} onClick={(event) => inPlace(event, () => navigate(href))}>
              {label}
            </Button>
          ) : (
            <Button component="a" size="sm" href={href} target="_blank" rel="noreferrer">
              {label}
            </Button>
          )}
        </div>
      )}
      <section className="sky-made-sec">
        <h3>Kept</h3>
        {item.usable && <p>{item.place}</p>}
        {item.problem && <p className={item.usable ? undefined : 'sky-made-why'}>{item.problem}</p>}
        {item.usable && onMac && how !== 'file' && finder && (
          <div className="sky-made-kept">
            <button type="button" className="sky-showlink" onClick={reveal}>
              Show in Finder
            </button>
          </div>
        )}
        {trouble && (
          <p className="sky-made-why" role="alert">
            {trouble}
          </p>
        )}
        <button
          type="button"
          className="sky-showlink sky-made-delete"
          // The next file's details take this one's place, so the second half of a double click must not remove that too.
          onClick={(event) => event.detail < 2 && onRemove()}
        >
          Remove from Reference Files
        </button>
      </section>
    </>
  )
}
