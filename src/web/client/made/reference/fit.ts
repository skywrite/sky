import { type ReferenceItem, shapeOf } from './items.ts'

const GAP = 14
/**
 * The pictures' height moves between these, so the row in Sky Made fills its column from edge to edge.
 * They are this far apart because one more slide in a row of three takes a third off the height.
 */
const LOW = 102
const HIGH = 150

/** On a phone two slides fit across. The swiped row and the page with all of them share this height too. */
export const twoAcross = (width: number): number => Math.floor(((width - GAP) / 2 / 1.7778) * 10) / 10

/**
 * As many whole pictures as one row holds, and the height that makes them fill it. The page with all
 * of them uses the same height, so a picture is the same size in both places.
 */
export function fit(
  items: readonly ReferenceItem[],
  width: number,
): { shown: readonly ReferenceItem[]; height: number } {
  let shown: readonly ReferenceItem[] = []
  let height = HIGH
  let across = 0
  for (const [index, item] of items.entries()) {
    across += shapeOf(item)
    const each = (width - GAP * index) / across
    if (each < LOW) break
    shown = items.slice(0, index + 1)
    height = Math.min(HIGH, Math.floor(each * 10) / 10)
  }
  return { shown, height }
}
