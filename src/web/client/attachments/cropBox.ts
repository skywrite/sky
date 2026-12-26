/** Moving the crop box in the photo editor: where it ends up when one of its handles is dragged. */

import type { UnitRect } from '#universal/photos/edit.ts'

/** The whole box, one of its four edges, or one of its four corners. */
export type CropHandle = 'move' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'

/** The edges and corners, clockwise from the top-left, as the editor draws them. */
export const CROP_HANDLES: readonly Exclude<CropHandle, 'move'>[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high))

/**
 * The crop after a handle has travelled `(dx, dy)` from where its drag began, all in fractions of
 * the picture. A dragged edge stops at the picture's edge and `min` short of the edge opposite it;
 * moving the whole box keeps its size and stops at the picture's edges.
 */
export function dragCrop(
  start: UnitRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  min: { w: number; h: number },
): UnitRect {
  if (handle === 'move') {
    return { ...start, x: clamp(start.x + dx, 0, 1 - start.w), y: clamp(start.y + dy, 0, 1 - start.h) }
  }
  let left = start.x
  let top = start.y
  let right = start.x + start.w
  let bottom = start.y + start.h
  if (handle === 'w' || handle === 'nw' || handle === 'sw') left = clamp(left + dx, 0, right - min.w)
  if (handle === 'e' || handle === 'ne' || handle === 'se') right = clamp(right + dx, left + min.w, 1)
  if (handle === 'n' || handle === 'nw' || handle === 'ne') top = clamp(top + dy, 0, bottom - min.h)
  if (handle === 's' || handle === 'sw' || handle === 'se') bottom = clamp(bottom + dy, top + min.h, 1)
  return { x: left, y: top, w: right - left, h: bottom - top }
}
