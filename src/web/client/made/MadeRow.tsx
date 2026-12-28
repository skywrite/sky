import { Cross } from '../day/day.tsx'
import { askLine, type MadeItem, removeLabel } from './items.ts'
import { kindLine } from './kinds.ts'
import { KindTile } from './KindTile.tsx'
import { trackOf } from './player.ts'
import { PlayTile } from './PlayTile.tsx'

/**
 * One made thing in the list: its kind, its title, and under it the words that asked for it.
 * Pressing anywhere on the row shows its details: the title is the control, stretched over the
 * row. Two things are pressed for themselves: a podcast's tile, which plays the episode, and the
 * × after the title, which a hover shows and which takes the thing off the list.
 */
export function MadeRow({
  item,
  picked,
  fresh,
  kept,
  onPick,
  onDelete,
}: {
  item: MadeItem
  picked: boolean
  /** Made since this browser last opened the page */
  fresh: boolean
  /** It is in Reference Files too, so its file stays when it leaves this list */
  kept: boolean
  onPick: () => void
  onDelete: () => void
}) {
  const asked = askLine(item)
  const track = trackOf(item)
  // The same words the day's files use for the × that sends a file to the Trash.
  const remove = removeLabel(item, kept) === 'Delete' ? 'Move to the Trash' : 'Remove from Sky Made'
  return (
    <div className="sky-made-row" data-picked={picked}>
      {track ? <PlayTile track={track} /> : <KindTile kind={item.kind} />}
      <span className="sky-made-text">
        <span className="sky-made-line">
          {fresh && <span className="sky-made-new" role="img" aria-label="New" />}
          <button type="button" className="sky-made-main" aria-pressed={picked} onClick={onPick}>
            <span className="sky-made-title">{item.title}</span>
            <span className="sky-made-kind">{kindLine(item.kind, item.detail, item.url)}</span>
          </button>
          <button type="button" className="sky-x" aria-label={remove} title={remove} onClick={onDelete}>
            <Cross />
          </button>
        </span>
        {asked && <span className="sky-made-ask">{asked}</span>}
      </span>
      <span className="sky-made-when">{item.time}</span>
    </div>
  )
}
