import { askLine, type MadeItem } from './items.ts'
import { kindLine } from './kinds.ts'
import { KindTile } from './KindTile.tsx'
import { trackOf } from './player.ts'
import { PlayTile } from './PlayTile.tsx'

/**
 * One made thing in the list: its kind, its title, and under it the words that asked for it.
 * Pressing it shows its details. A podcast's tile is its own control: it plays the episode.
 */
export function MadeRow({
  item,
  picked,
  fresh,
  onPick,
}: {
  item: MadeItem
  picked: boolean
  /** Made since this browser last opened the page */
  fresh: boolean
  onPick: () => void
}) {
  const asked = askLine(item)
  const track = trackOf(item)
  return (
    <div className="sky-made-row" data-picked={picked}>
      {track && <PlayTile track={track} />}
      <button type="button" className="sky-made-main" aria-pressed={picked} onClick={onPick}>
        {!track && <KindTile kind={item.kind} />}
        <span className="sky-made-text">
          <span className="sky-made-line">
            {fresh && <span className="sky-made-new" role="img" aria-label="New" />}
            <span className="sky-made-title">{item.title}</span>
            <span className="sky-made-kind">{kindLine(item.kind, item.detail)}</span>
          </span>
          {asked && <span className="sky-made-ask">{asked}</span>}
        </span>
      </button>
      <span className="sky-made-when">{item.time}</span>
    </div>
  )
}
