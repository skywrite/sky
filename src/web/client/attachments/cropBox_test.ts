import { assert, test } from '#test'
import type { UnitRect } from '#universal/photos/edit.ts'
import { CROP_HANDLES, dragCrop } from './cropBox.ts'

/** Thousandths, so a comparison reads as the fractions a person would write. */
const rounded = (rect: UnitRect) =>
  [rect.x, rect.y, rect.w, rect.h].map((side) => Math.round(side * 1000) / 1000).join(' ')

const MIN = { w: 0.1, h: 0.1 }

test('dragCrop moves one edge, a corner, or the whole box, and stops at the picture and at the opposite edge', () => {
  const box = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }

  assert({
    given: 'a centered crop and drags of the left edge, the bottom-right corner, the top edge, and the whole box',
    should: 'move only the sides that handle owns and keep the box the same size when it is moved',
    actual: {
      leftEdgeIn: rounded(dragCrop(box, 'w', 0.1, 0.3, MIN)),
      bottomRightOut: rounded(dragCrop(box, 'se', 0.1, 0.05, MIN)),
      topEdgeDown: rounded(dragCrop(box, 'n', 0.3, 0.2, MIN)),
      moved: rounded(dragCrop(box, 'move', -0.1, 0.1, MIN)),
    },
    expected: {
      leftEdgeIn: '0.3 0.2 0.5 0.6',
      bottomRightOut: '0.2 0.2 0.7 0.65',
      topEdgeDown: '0.2 0.4 0.6 0.4',
      moved: '0.1 0.3 0.6 0.6',
    },
  })

  assert({
    given: 'drags that would leave the picture or push an edge past the one opposite',
    should: 'stop at the picture’s edge, keep the smallest allowed size, and never flip the box',
    actual: {
      leftPastThePicture: rounded(dragCrop(box, 'w', -0.9, 0, MIN)),
      cornerPastThePicture: rounded(dragCrop(box, 'se', 0.9, 0.9, MIN)),
      leftPastTheRightEdge: rounded(dragCrop(box, 'w', 0.9, 0, MIN)),
      bottomPastTheTopEdge: rounded(dragCrop(box, 's', 0, -0.9, MIN)),
      movedPastTheCorner: rounded(dragCrop(box, 'move', 0.9, -0.9, MIN)),
    },
    expected: {
      leftPastThePicture: '0 0.2 0.8 0.6',
      cornerPastThePicture: '0.2 0.2 0.8 0.8',
      leftPastTheRightEdge: '0.7 0.2 0.1 0.6',
      bottomPastTheTopEdge: '0.2 0.2 0.6 0.1',
      movedPastTheCorner: '0.4 0 0.6 0.6',
    },
  })

  assert({
    given: 'the handles the editor draws',
    should: 'be the four corners and four edges, each of which changes the full-picture crop when dragged inward',
    actual: CROP_HANDLES.map((handle) => {
      const dx = handle.includes('w') ? 0.2 : handle.includes('e') ? -0.2 : 0
      const dy = handle.includes('n') ? 0.2 : handle.includes('s') ? -0.2 : 0
      const next = dragCrop({ x: 0, y: 0, w: 1, h: 1 }, handle, dx, dy, MIN)
      return `${handle}:${rounded(next)}`
    }),
    expected: [
      'nw:0.2 0.2 0.8 0.8',
      'n:0 0.2 1 0.8',
      'ne:0 0.2 0.8 0.8',
      'e:0 0 0.8 1',
      'se:0 0 0.8 0.8',
      's:0 0 1 0.8',
      'sw:0.2 0 0.8 0.8',
      'w:0.2 0 0.8 1',
    ],
  })
})
