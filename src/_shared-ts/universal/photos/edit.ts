/**
 * What one saved photo edit is, in the terms the browser and the service share.
 *
 * An edit is described against the photo as it is displayed today, camera orientation already
 * applied: clockwise quarter turns first, then the part to keep. Everything a person does in one
 * visit to the editor travels as a single edit, so the photo is re-compressed once however many
 * times they turned it or moved the crop.
 *
 * Positions are fractions of the picture (0–1), the shape face boxes already use. The editor
 * never needs the photo's pixel size, and a box can follow its photo through an edit.
 */

/** A rectangle as fractions of a picture: `x` and `y` are its top-left corner. */
export interface UnitRect {
  x: number
  y: number
  w: number
  h: number
}

export type QuarterTurns = 0 | 1 | 2 | 3

export interface PhotoEdit {
  /** Clockwise quarter turns */
  turns: QuarterTurns
  /** The part to keep, as fractions of the turned picture; left out, the whole picture stays */
  crop?: UnitRect
}

export const WHOLE_PICTURE: UnitRect = { x: 0, y: 0, w: 1, h: 1 }

/** A thousandth of the picture: closer to an edge than this is the edge. */
const EDGE = 0.001

/** Sums such as `1 - 0.2 - 0.3` pick up binary noise; a rectangle is never finer than this. */
const tidy = (value: number): number => Math.round(value * 1e9) / 1e9

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high)

/** Any whole number of clockwise quarter turns, as the 0–3 it comes to. */
export function quarterTurns(turns: number): QuarterTurns {
  return (((Math.round(turns) % 4) + 4) % 4) as QuarterTurns
}

/** True when a crop keeps everything, or near enough that no one could tell. */
export function isWholePicture(crop: UnitRect | undefined): boolean {
  if (!crop) return true
  return crop.x <= EDGE && crop.y <= EDGE && crop.x + crop.w >= 1 - EDGE && crop.y + crop.h >= 1 - EDGE
}

/** True when saving the edit would change the photo. */
export function changesPicture(edit: PhotoEdit): boolean {
  return edit.turns !== 0 || !isWholePicture(edit.crop)
}

/** An edit out of a request body, its crop held inside the picture; null when malformed. */
export function photoEditOf(value: unknown): PhotoEdit | null {
  const record = value as { turns?: unknown; crop?: unknown } | null
  if (!record || typeof record !== 'object') return null
  const turns = record.turns ?? 0
  if (typeof turns !== 'number' || !Number.isInteger(turns) || turns < 0 || turns > 3) return null
  if (record.crop === undefined || record.crop === null) return { turns: turns as QuarterTurns }
  const crop = record.crop as Partial<UnitRect>
  const sides = [crop.x, crop.y, crop.w, crop.h]
  if (!sides.every((side): side is number => typeof side === 'number' && Number.isFinite(side))) return null
  const [x, y, w, h] = sides as [number, number, number, number]
  if (x < -EDGE || y < -EDGE || w <= 0 || h <= 0 || x + w > 1 + EDGE || y + h > 1 + EDGE) return null
  const left = clamp(x, 0, 1)
  const top = clamp(y, 0, 1)
  return {
    turns: turns as QuarterTurns,
    crop: { x: left, y: top, w: tidy(clamp(x + w, 0, 1) - left), h: tidy(clamp(y + h, 0, 1) - top) },
  }
}

/** Where a rectangle sits once its picture has turned clockwise. */
export function turnRect(rect: UnitRect, turns: QuarterTurns): UnitRect {
  switch (turns) {
    case 1:
      return { x: tidy(1 - rect.y - rect.h), y: rect.x, w: rect.h, h: rect.w }
    case 2:
      return { x: tidy(1 - rect.x - rect.w), y: tidy(1 - rect.y - rect.h), w: rect.w, h: rect.h }
    case 3:
      return { x: rect.y, y: tidy(1 - rect.x - rect.w), w: rect.h, h: rect.w }
    default:
      return rect
  }
}

/**
 * Where a rectangle of the old picture sits in the edited one: turned with it, then measured
 * against the part that was kept and trimmed to it. Null when less than half of the rectangle is
 * still in the picture.
 */
export function rectAfterEdit(rect: UnitRect, edit: PhotoEdit): UnitRect | null {
  const turned = turnRect(rect, edit.turns)
  const crop = edit.crop ?? WHOLE_PICTURE
  const left = Math.max(turned.x, crop.x)
  const top = Math.max(turned.y, crop.y)
  const right = Math.min(turned.x + turned.w, crop.x + crop.w)
  const bottom = Math.min(turned.y + turned.h, crop.y + crop.h)
  if (right <= left || bottom <= top) return null
  if ((right - left) * (bottom - top) < turned.w * turned.h * 0.5) return null
  return {
    x: tidy((left - crop.x) / crop.w),
    y: tidy((top - crop.y) / crop.h),
    w: tidy((right - left) / crop.w),
    h: tidy((bottom - top) / crop.h),
  }
}

/** A picture's size once it has turned: width and height trade places on an odd turn. */
export function turnedSize(width: number, height: number, turns: QuarterTurns): { width: number; height: number } {
  return turns % 2 === 1 ? { width: height, height: width } : { width, height }
}

/**
 * The kept part in whole pixels of a `width × height` picture: at least one pixel each way and
 * never past an edge.
 */
export function cropPixels(
  crop: UnitRect | undefined,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } {
  const kept = crop ?? WHOLE_PICTURE
  const left = clamp(Math.round(kept.x * width), 0, width - 1)
  const top = clamp(Math.round(kept.y * height), 0, height - 1)
  const right = clamp(Math.round((kept.x + kept.w) * width), left + 1, width)
  const bottom = clamp(Math.round((kept.y + kept.h) * height), top + 1, height)
  return { left, top, width: right - left, height: bottom - top }
}
