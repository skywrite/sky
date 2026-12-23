import { Button } from '@mantine/core'
import type { CSSProperties } from 'react'
import { useNarrowLayout } from '../../shell/useNarrowLayout.ts'
import { fit, twoAcross } from './fit.ts'
import type { ReferenceItem } from './items.ts'
import { readReferences, type ReferenceList } from './list.ts'
import { Tile } from './Tile.tsx'
import { useWidth } from './useWidth.ts'
import './RecentRow.css'

/**
 * Reference Files at the top of Sky Made: the ones kept or used last, in one row. The rest are a
 * press away. On a phone the row is swiped instead.
 */
export function RecentRow({
  list,
  pickedId,
  onPick,
  onAll,
  onAddFile,
}: {
  list: ReferenceList
  /** The one the side panel is showing */
  pickedId?: string
  onPick: (item: ReferenceItem, page: number) => void
  onAll: () => void
  onAddFile: () => void
}) {
  const narrow = useNarrowLayout()
  const { ref, width } = useWidth<HTMLElement>()
  const items = list.items ?? []
  const { shown, height } = narrow ? { shown: items, height: twoAcross(width) } : fit(items, width)
  return (
    <section className="sky-ref-recent" aria-label="Reference Files" ref={ref}>
      <h2 className="sky-made-day">
        Reference Files
        {items.length > 0 && (
          <button type="button" className="sky-showlink" onClick={onAll}>
            See all
          </button>
        )}
      </h2>
      {items.length > 0 ? (
        <div className="sky-ref-recent-row" style={{ '--pic-h': `${height}px` } as CSSProperties}>
          {shown.map((item) => (
            <Tile key={item.id} item={item} picked={item.id === pickedId} onPick={(page) => onPick(item, page)} />
          ))}
        </div>
      ) : list.items ? (
        <div className="sky-ref-recent-empty">
          <p>Keep a deck, a document or a picture here, and Sky can make the next one from it.</p>
          <Button size="sm" onClick={onAddFile}>
            Add a file
          </Button>
        </div>
      ) : (
        <div className="sky-ref-recent-empty" role="alert">
          <p>{list.error}</p>
          <Button size="sm" onClick={() => void readReferences()}>
            Try again
          </Button>
        </div>
      )}
    </section>
  )
}
