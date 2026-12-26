import { assert, test } from '#test'
import {
  changesPicture,
  cropPixels,
  isWholePicture,
  photoEditOf,
  quarterTurns,
  rectAfterEdit,
  turnedSize,
  turnRect,
} from './edit.ts'

test('quarterTurns folds any number of clockwise turns into 0–3', () => {
  assert({
    given: 'turns counted past a full circle and counter-clockwise',
    should: 'come to the same four positions',
    actual: [0, 1, 4, 5, -1, -4, -6].map(quarterTurns),
    expected: [0, 1, 0, 1, 3, 0, 2],
  })
})

test('turnRect keeps a rectangle on the same part of the picture as it turns', () => {
  // A box hugging the top-left corner: 10% from the left, 20% from the top, 30% wide, 40% tall.
  const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }

  assert({
    given: 'a box near the top-left corner and one, two and three clockwise quarter turns',
    should: 'land near the top-right, the bottom-right and the bottom-left, trading width and height on odd turns',
    actual: [turnRect(box, 0), turnRect(box, 1), turnRect(box, 2), turnRect(box, 3)],
    expected: [
      box,
      { x: 0.4, y: 0.1, w: 0.4, h: 0.3 },
      { x: 0.6, y: 0.4, w: 0.3, h: 0.4 },
      { x: 0.2, y: 0.6, w: 0.4, h: 0.3 },
    ],
  })

  assert({
    given: 'four quarter turns one after another',
    should: 'bring the box back where it started',
    actual: turnRect(turnRect(turnRect(turnRect(box, 1), 1), 1), 1),
    expected: box,
  })
})

test('rectAfterEdit carries a box into the edited picture and drops one that was mostly cropped away', () => {
  const rightHalf = { x: 0.5, y: 0, w: 0.5, h: 1 }

  assert({
    given: 'a crop to the right half and boxes inside it, straddling its edge, and outside it',
    should: 'measure the kept box against the crop, trim the straddling one, and drop the rest',
    actual: {
      inside: rectAfterEdit({ x: 0.6, y: 0.2, w: 0.2, h: 0.2 }, { turns: 0, crop: rightHalf }),
      mostlyInside: rectAfterEdit({ x: 0.45, y: 0.2, w: 0.2, h: 0.2 }, { turns: 0, crop: rightHalf }),
      mostlyOutside: rectAfterEdit({ x: 0.35, y: 0.2, w: 0.2, h: 0.2 }, { turns: 0, crop: rightHalf }),
      outside: rectAfterEdit({ x: 0.1, y: 0.2, w: 0.2, h: 0.2 }, { turns: 0, crop: rightHalf }),
    },
    expected: {
      inside: { x: 0.2, y: 0.2, w: 0.4, h: 0.2 },
      mostlyInside: { x: 0, y: 0.2, w: 0.3, h: 0.2 },
      mostlyOutside: null,
      outside: null,
    },
  })

  assert({
    given: 'one clockwise turn followed by a crop to the top half of the turned picture',
    should: 'turn the box first, then measure it against the crop',
    actual: rectAfterEdit({ x: 0.1, y: 0.6, w: 0.2, h: 0.2 }, { turns: 1, crop: { x: 0, y: 0, w: 1, h: 0.5 } }),
    expected: { x: 0.2, y: 0.2, w: 0.2, h: 0.4 },
  })

  assert({
    given: 'an edit that only turns the picture',
    should: 'keep every box',
    actual: rectAfterEdit({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, { turns: 2 }),
    expected: { x: 0.6, y: 0.4, w: 0.3, h: 0.4 },
  })
})

test('photoEditOf accepts a well-formed edit and refuses anything else', () => {
  assert({
    given: 'request bodies with and without a crop, and one whose crop is a hair past the edge',
    should: 'return the edit with its crop held inside the picture',
    actual: [
      photoEditOf({ turns: 1 }),
      photoEditOf({ turns: 0, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }),
      photoEditOf({ crop: { x: -0.0004, y: 0, w: 1.0008, h: 1 } }),
    ],
    expected: [
      { turns: 1 },
      { turns: 0, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } },
      { turns: 0, crop: { x: 0, y: 0, w: 1, h: 1 } },
    ],
  })

  assert({
    given: 'bodies with a bad turn count, an empty or outside crop, text for a number, or no object at all',
    should: 'refuse each one',
    actual: [
      photoEditOf({ turns: 4 }),
      photoEditOf({ turns: 0.5 }),
      photoEditOf({ turns: 0, crop: { x: 0, y: 0, w: 0, h: 1 } }),
      photoEditOf({ turns: 0, crop: { x: 0.6, y: 0, w: 0.6, h: 1 } }),
      photoEditOf({ turns: 0, crop: { x: '0', y: 0, w: 1, h: 1 } }),
      photoEditOf({ turns: 0, crop: { x: Number.NaN, y: 0, w: 1, h: 1 } }),
      photoEditOf(null),
      photoEditOf('turns'),
    ],
    expected: [null, null, null, null, null, null, null, null],
  })
})

test('changesPicture is false until the picture is turned or really cropped', () => {
  assert({
    given: 'no change, a crop that keeps all but a hair, a real crop, and a turn',
    should: 'only call the last two a change',
    actual: [
      changesPicture({ turns: 0 }),
      changesPicture({ turns: 0, crop: { x: 0.0004, y: 0, w: 0.9995, h: 1 } }),
      changesPicture({ turns: 0, crop: { x: 0.1, y: 0, w: 0.9, h: 1 } }),
      changesPicture({ turns: 3 }),
      isWholePicture(undefined),
    ],
    expected: [false, false, true, true, true],
  })
})

test('cropPixels and turnedSize give whole pixels inside the turned picture', () => {
  assert({
    given: 'a 400 × 300 picture, one turn, and crops including one thinner than a pixel at the far edge',
    should: 'trade width and height, round to whole pixels, and never return an empty or outside area',
    actual: {
      turned: turnedSize(400, 300, 1),
      upright: turnedSize(400, 300, 2),
      whole: cropPixels(undefined, 300, 400),
      middle: cropPixels({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 300, 400),
      thirds: cropPixels({ x: 1 / 3, y: 0, w: 1 / 3, h: 1 }, 100, 50),
      sliver: cropPixels({ x: 0.9999, y: 0.9999, w: 0.0001, h: 0.0001 }, 300, 400),
    },
    expected: {
      turned: { width: 300, height: 400 },
      upright: { width: 400, height: 300 },
      whole: { left: 0, top: 0, width: 300, height: 400 },
      middle: { left: 75, top: 100, width: 150, height: 200 },
      thirds: { left: 33, top: 0, width: 34, height: 50 },
      sliver: { left: 299, top: 399, width: 1, height: 1 },
    },
  })
})
