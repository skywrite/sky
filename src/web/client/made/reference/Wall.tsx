import { bySubject, NEW, type ReferenceItem } from './items.ts'
import { Tile } from './Tile.tsx'
import './Wall.css'

/** Everything kept, as pictures under the subject they belong to. */
export function Wall({
  items,
  verb,
  pickedId,
  onPick,
}: {
  items: readonly ReferenceItem[]
  /** What pressing a picture does, for a screen reader */
  verb?: string
  /** The one the side panel is showing */
  pickedId?: string
  onPick: (item: ReferenceItem, page: number) => void
}) {
  return (
    <div className="sky-ref-groups">
      {bySubject(items).map(({ subject, items: group }) => (
        <section key={subject} className="sky-ref-group" aria-label={subject || NEW}>
          <h2 className="sky-ref-subject">{subject || NEW}</h2>
          <div className="sky-ref-row">
            {group.map((item) => (
              <Tile
                key={item.id}
                item={item}
                verb={verb}
                picked={item.id === pickedId}
                onPick={(page) => onPick(item, page)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
