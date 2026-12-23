import { type CSSProperties, useState } from 'react'
import { breakable, coverOf, pagesOf, type ReferenceItem, shapeOf } from './items.ts'
import { useFlip } from './useFlip.ts'
import './Tile.css'

/**
 * One reference file: its picture, and its name under it. Moving the pointer across the picture flips
 * through its pages, so a deck is recognized without opening it; a press picks it at that page.
 */
export function Tile({
  item,
  verb = 'See',
  picked = false,
  onPick,
}: {
  item: ReferenceItem
  /** What a press does, for a screen reader */
  verb?: string
  /** The side panel is showing this one */
  picked?: boolean
  onPick: (page: number) => void
}) {
  const pages = pagesOf(item)
  const { at, handlers, onKeyDown, onBlur, now } = useFlip(pages.length)
  const cover = coverOf(item)
  const shape = shapeOf(item)
  // Its other pages are fetched once somebody comes near, so a wall of decks opens with one picture each.
  const [near, setNear] = useState(false)
  return (
    <button
      type="button"
      className="sky-ref-tile"
      data-tall={shape < 1.2 || undefined}
      style={{ '--ratio': shape } as CSSProperties}
      aria-label={`${verb} ${item.title}`}
      aria-pressed={verb === 'See' ? picked : undefined}
      onClick={() => onPick(now() ?? 0)}
      onPointerEnter={(event) => event.pointerType !== 'touch' && setNear(true)}
      onFocus={() => setNear(true)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <span className="sky-ref-pic" {...handlers}>
        {cover ? (
          <img src={cover.small} alt="" draggable={false} loading="lazy" />
        ) : (
          <span className="sky-ref-paper">
            <b>{breakable(item.title)}</b>
            {item.kind}
          </span>
        )}
        {near &&
          pages.length > 1 &&
          pages.map((page, index) => (
            <img
              key={page.small}
              className="sky-ref-over"
              src={page.small}
              alt=""
              draggable={false}
              data-shown={index === at || undefined}
              // Until it has arrived, the picture under it stays in sight.
              onLoad={(event) => event.currentTarget.setAttribute('data-ready', '')}
            />
          ))}
      </span>
      <span className="sky-ref-ticks" aria-hidden="true" data-on={at !== null || undefined}>
        {pages.length > 1 && pages.map((page, index) => <i key={page.small} data-now={index === at || undefined} />)}
      </span>
      <span className="sky-ref-name">{breakable(item.title)}</span>
    </button>
  )
}
