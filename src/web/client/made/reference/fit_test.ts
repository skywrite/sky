import { assert, test } from '#test'
import { fit, twoAcross } from './fit.ts'
import type { ReferenceItem } from './items.ts'

const shaped = (...shapes: number[]) =>
  shapes.map((shape) => ({ kind: 'Picture', pictures: { at: '/p', shapes: [shape], cover: null } }) as ReferenceItem)

/** How wide the row comes out, pictures and the gaps between them. */
const across = (items: readonly ReferenceItem[], height: number) =>
  items.reduce((sum, item) => sum + item.pictures!.shapes[0]! * height, 0) + 14 * (items.length - 1)

test('the row fills its column with whole pictures, whatever their shapes', () => {
  const items = shaped(1.778, 1.778, 0.85, 2.15, 1.778, 1.778, 1.778, 1.778)
  const rows = [640, 724, 808, 880, 1100].map((width) => ({ width, ...fit(items, width) }))
  assert({
    given: 'five column widths and more files than fit any of them',
    should: 'stay within a pixel of the edge, and between the smallest and the largest picture',
    actual: rows.map(({ width, shown, height }) => [
      Math.abs(width - across(shown, height)) < 1,
      height >= 102 && height <= 150,
      shown.length >= 3,
    ]),
    expected: rows.map(() => [true, true, true]),
  })
})

test('a few files are not blown up to fill the row, and a phone fits two slides', () => {
  assert({
    given: 'one file in a wide column, none at all, and a phone’s column',
    should: 'stop at the largest size, show nothing, and leave room for two slides and their gap',
    actual: [fit(shaped(1.778), 900).height, fit([], 900).shown.length, Math.round(twoAcross(354) * 1.7778 * 2 + 14)],
    expected: [150, 0, 354],
  })
})
