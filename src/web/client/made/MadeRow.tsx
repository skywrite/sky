import { askLine, type MadeItem } from './items.ts'
import { kindLine } from './kinds.ts'
import { KindTile } from './KindTile.tsx'

/** One made thing in the list: its kind, its title, and under it the words that asked for it. Pressing it shows its details. */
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
  return (
    <div className="sky-made-row" data-picked={picked}>
      <button type="button" className="sky-made-main" aria-pressed={picked} onClick={onPick}>
        <KindTile kind={item.kind} />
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
