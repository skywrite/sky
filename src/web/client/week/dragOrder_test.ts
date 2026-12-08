import { assert, test } from '#test'
import { clampTravel, landingIndex, landingOffset, moved, placeAt, rowShifts } from './dragOrder.ts'

/** Four rows with a tall second one, stacked with no space between them. */
const BOXES = [
  { top: 100, height: 60 },
  { top: 160, height: 100 },
  { top: 260, height: 60 },
  { top: 320, height: 60 },
]

test('drag order - a row lands past each row whose middle its own middle has crossed', () => {
  assert({
    given:
      'the first row carried down a little, past the tall row, past the third, and to the end; and the last carried up',
    should: 'stay home until a middle is crossed, then land beyond every row it passed',
    actual: [
      landingIndex(BOXES, 0, 0),
      landingIndex(BOXES, 0, 70),
      landingIndex(BOXES, 0, 81),
      landingIndex(BOXES, 0, 161),
      landingIndex(BOXES, 0, 400),
      landingIndex(BOXES, 3, -59),
      landingIndex(BOXES, 3, -61),
      landingIndex(BOXES, 3, -400),
      landingIndex(BOXES, 1, -81),
    ],
    expected: [0, 0, 1, 2, 3, 3, 2, 0, 0],
  })
})

test('drag order - the rows a lifted row passes close the gap it left, and it lands flush', () => {
  assert({
    given: 'the first row over the third place, the last over the second, and the tall row over the first',
    should: 'slide exactly the passed rows by the lifted row’s height, and carry the lifted row to the freed edge',
    actual: [
      [rowShifts(BOXES, 0, 2), landingOffset(BOXES, 0, 2)],
      [rowShifts(BOXES, 3, 1), landingOffset(BOXES, 3, 1)],
      [rowShifts(BOXES, 1, 0), landingOffset(BOXES, 1, 0)],
      [rowShifts(BOXES, 2, 2), landingOffset(BOXES, 2, 2)],
    ],
    expected: [
      [[0, -60, -60, 0], 160],
      [[0, 60, 60, 0], -160],
      [[100, 0, 0, 0], -60],
      [[0, 0, 0, 0], 0],
    ],
  })
})

test('drag order - each row is numbered as if the lifted row were dropped where it hovers', () => {
  const places = (from: number, to: number) => [0, 1, 2, 3].map((index) => placeAt(index, from, to))
  assert({
    given: 'the first row held over the third place, the last over the second, and a row still at home',
    should: 'give the lifted row its new place and shift only the rows it passed',
    actual: [places(0, 2), places(3, 1), places(2, 2)],
    expected: [
      [2, 0, 1, 3],
      [0, 2, 3, 1],
      [0, 1, 2, 3],
    ],
  })
})

test('drag order - a move puts one item in its new place and keeps the rest in order', () => {
  const list = ['a', 'b', 'c', 'd']
  assert({
    given: 'moves down, up, to the same place, and past the end',
    should: 'return a new list each time and leave the original alone',
    actual: [moved(list, 0, 2), moved(list, 3, 0), moved(list, 1, 1), moved(list, 1, 9), list],
    expected: [
      ['b', 'c', 'a', 'd'],
      ['d', 'a', 'b', 'c'],
      ['a', 'b', 'c', 'd'],
      ['a', 'c', 'd', 'b'],
      ['a', 'b', 'c', 'd'],
    ],
  })
})

test('drag order - visual travel stays within the list, with reach for tall rows', () => {
  assert({
    given:
      'the last row dragged far above the list, the first far below, a tall row above a short first, and a small move',
    should: 'clamp at the list edges without blocking the tall row from crossing the first row’s middle',
    actual: [
      clampTravel(BOXES, 3, -500),
      clampTravel(BOXES, 0, 500),
      clampTravel(BOXES, 1, -500),
      clampTravel(BOXES, 2, -30),
    ],
    expected: [-221, 221, -81, -30],
  })
})
