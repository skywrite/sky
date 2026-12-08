/**
 * The arithmetic of dragging one row of a list to a new place. The rows are measured once, at
 * rest, when the row is lifted; everything after is worked out against those boxes, so rows
 * sliding out of the way never move the ground the pointer is read against.
 */

/** A row at rest: its top edge and its height, in the list's own order. */
export interface RowBox {
  top: number
  height: number
}

const middle = (box: RowBox) => box.top + box.height / 2

/** The place a lifted row would land, having travelled `travel` from home: it passes a row when its middle crosses that row's. */
export function landingIndex(boxes: RowBox[], from: number, travel: number): number {
  const held = middle(boxes[from]) + travel
  let index = from
  for (let i = from + 1; i < boxes.length; i++) if (held > middle(boxes[i])) index = i
  for (let i = from - 1; i >= 0; i--) if (held < middle(boxes[i])) index = i
  return index
}

/** How far each row stands from home while the lifted row hovers over `to`: the rows it passed close the gap it left. */
export function rowShifts(boxes: RowBox[], from: number, to: number): number[] {
  const next = boxes[from + 1] ?? boxes[from]
  const previous = boxes[from - 1] ?? boxes[from]
  // The lifted row's height, and the space between it and the row beside it.
  const pitch =
    from + 1 < boxes.length
      ? next.top - boxes[from].top
      : boxes[from].top + boxes[from].height - (previous.top + previous.height)
  return boxes.map((_, index) => {
    if (index > from && index <= to) return -pitch
    if (index < from && index >= to) return pitch
    return 0
  })
}

/** The place the row at `index` would hold if the row lifted from `from` were dropped at `to`. */
export function placeAt(index: number, from: number, to: number): number {
  if (index === from) return to
  if (index > from && index <= to) return index - 1
  if (index < from && index >= to) return index + 1
  return index
}

/** How far the lifted row itself travels to sit at `to`. */
export function landingOffset(boxes: RowBox[], from: number, to: number): number {
  if (to > from) return boxes[to].top + boxes[to].height - (boxes[from].top + boxes[from].height)
  if (to < from) return boxes[to].top - boxes[from].top
  return 0
}

/** Clamps a lifted row's visual travel to its list, with reach for a tall row to cross a short edge row. */
export function clampTravel(boxes: RowBox[], from: number, travel: number): number {
  const last = boxes.length - 1
  const min = Math.min(landingOffset(boxes, from, 0), middle(boxes[0]) - middle(boxes[from]) - 1)
  const max = Math.max(landingOffset(boxes, from, last), middle(boxes[last]) - middle(boxes[from]) + 1)
  return Math.max(min, Math.min(max, travel))
}

/** The list with the item at `from` moved to `to`. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item)
  return next
}
