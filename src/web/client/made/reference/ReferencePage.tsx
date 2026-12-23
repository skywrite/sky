import { Button } from '@mantine/core'
import { type CSSProperties, type ReactNode, useEffect } from 'react'
import { useNarrowLayout } from '../../shell/useNarrowLayout.ts'
import { MadeFrame, type MadeFrameProps } from '../MadeFrame.tsx'
import { fit, twoAcross } from './fit.ts'
import { bySubject, type ReferenceItem } from './items.ts'
import { readReferences, type ReferenceList } from './list.ts'
import { useWidth } from './useWidth.ts'
import { Wall } from './Wall.tsx'
import './ReferencePage.css'

/** Every reference file, by subject, in Sky Made's own frame. */
export function ReferencePage({
  list,
  asked,
  wide,
  details,
  onPick,
  onMade,
  onChat,
  frame,
}: {
  list: ReferenceList
  /** The one picked by hand, or by the page's address */
  asked: ReferenceItem | undefined
  /** There is room for a side panel beside the page */
  wide: boolean
  details: (item: ReferenceItem) => ReactNode
  onPick: (item: ReferenceItem, page: number) => void
  /** Go to Sky Made */
  onMade: () => void
  onChat: () => void
  frame: Pick<MadeFrameProps, 'rail' | 'adding' | 'notice' | 'onClose'>
}) {
  const narrow = useNarrowLayout()
  const { ref, width } = useWidth<HTMLDivElement>()
  const items = list.items ?? []
  const title = asked?.title
  useEffect(() => {
    document.title = title ? `sky · Reference Files · ${title}` : 'sky · Reference Files'
  }, [title])
  // Like Sky Made: a wide screen always has something's details open, the first until one is picked.
  const selected = asked ?? (wide ? bySubject(items)[0]?.items[0] : undefined)
  // The pictures are the size they are in Sky Made's row, which the ones used last decide.
  const height = narrow ? twoAcross(width) : fit(items, width).height
  return (
    <MadeFrame
      {...frame}
      crumbs={[
        { label: 'Chat', far: true, onClick: onChat },
        { label: 'Sky Made', onClick: onMade },
      ]}
      name="Reference Files"
      dropWords="Drop to keep it here"
      action={
        items.length > 0 && (
          <Button size="sm" onClick={frame.adding.pick}>
            Add a file
          </Button>
        )
      }
      side={selected && details(selected)}
      asked={Boolean(asked)}
    >
      {list.items?.length === 0 ? (
        <div className="sky-made-empty">
          <h2>Start from something you already have</h2>
          <p>Keep a deck, a document or a picture here, and Sky can make the next one from it.</p>
          <div className="sky-ref-empty-acts">
            <Button variant="primary" onClick={frame.adding.pick}>
              Add a file
            </Button>
            <Button onClick={onMade}>Choose from Sky Made</Button>
          </div>
        </div>
      ) : (
        <div className="sky-col sky-made-col">
          {list.error && (
            <div className="sky-made-trouble" role="alert">
              <p>{list.error}</p>
              <Button onClick={() => void readReferences()}>Try again</Button>
            </div>
          )}
          <div className="sky-ref-all" ref={ref} style={{ '--pic-h': `${height}px` } as CSSProperties}>
            <Wall items={items} pickedId={selected?.id} onPick={onPick} />
          </div>
        </div>
      )}
    </MadeFrame>
  )
}
