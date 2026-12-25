/**
 * Pure hit-testing and identity matching helpers for MediaViewer face overlays:
 * - Proximity reveal when moving the pointer near a person's face on the photo
 * - Reliable matching between `People & Links` chips and detected face regions
 */

export interface BoxRect {
  x: number
  y: number
  w: number
  h: number
}

export interface ViewportRect {
  left: number
  top: number
  width: number
  height: number
}

export interface PositionedFaceRegion {
  regionId: string
  box: BoxRect
}

export interface FacePersonDecision {
  kind: 'auto' | 'tentative' | 'unnamed'
  personName?: string
  personPath?: string
}

export interface PersonHoverTarget {
  raw: string
  label?: string | null
  path?: string | null
}

/**
 * Find the face region closest to a viewport pointer coordinate within a generous proximity halo.
 * Works accurately at any CSS zoom level when `imageRect` comes from `img.getBoundingClientRect()`.
 */
export function findNearestFaceRegion(
  point: { x: number; y: number },
  imageRect: ViewportRect,
  regions: readonly PositionedFaceRegion[],
): string | null {
  if (imageRect.width <= 0 || imageRect.height <= 0 || regions.length === 0) return null

  let bestId: string | null = null
  let bestEdgeDist = Number.POSITIVE_INFINITY
  let bestCenterDist = Number.POSITIVE_INFINITY

  for (const region of regions) {
    const left = imageRect.left + region.box.x * imageRect.width
    const top = imageRect.top + region.box.y * imageRect.height
    const width = region.box.w * imageRect.width
    const height = region.box.h * imageRect.height
    const right = left + width
    const bottom = top + height

    const dx = point.x < left ? left - point.x : point.x > right ? point.x - right : 0
    const dy = point.y < top ? top - point.y : point.y > bottom ? point.y - bottom : 0
    const edgeDist = Math.hypot(dx, dy)

    // Generous halo proportional to the face size, with a comfortable minimum for smaller faces in group shots.
    const threshold = Math.min(120, Math.max(52, Math.max(width, height) * 0.85))
    if (edgeDist > threshold) continue

    const centerDist = Math.hypot(point.x - (left + width / 2), point.y - (top + height / 2))
    const strictlyCloserEdge = edgeDist < bestEdgeDist - 1
    const tiedEdgeCloserCenter = Math.abs(edgeDist - bestEdgeDist) <= 1 && centerDist < bestCenterDist

    if (strictlyCloserEdge || tiedEdgeCloserCenter) {
      bestId = region.regionId
      bestEdgeDist = edgeDist
      bestCenterDist = centerDist
    }
  }

  return bestId
}

function normalizePersonName(value: string): string {
  return value
    .trim()
    .replace(/^people\//i, '')
    .replace(/\.md$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function normalizePersonPath(value: string): string {
  return value.trim().replaceAll('\\', '/').replace(/^\/+/, '').replace(/\.md$/i, '').toLowerCase()
}

/**
 * True when a detected face region belongs to the hovered/focused `People & Links` person chip,
 * matching across canonical file paths, resolved display labels, and slug/spaced name forms.
 */
export function regionMatchesPerson(decision: FacePersonDecision, target: PersonHoverTarget | null): boolean {
  if (!target || decision.kind === 'unnamed') return false
  if (/^places\//i.test(target.raw.trim())) return false

  const regionPath = decision.personPath ? normalizePersonPath(decision.personPath) : ''
  const targetPath = target.path ? normalizePersonPath(target.path) : ''
  if (regionPath && targetPath && regionPath === targetPath) return true

  const rawPath = normalizePersonPath(target.raw)
  if (regionPath && rawPath && regionPath === rawPath) return true

  const regionName = decision.personName ? normalizePersonName(decision.personName) : ''
  if (!regionName) return false

  if (target.raw && normalizePersonName(target.raw) === regionName) return true
  if (target.label && normalizePersonName(target.label) === regionName) return true
  if (target.path && normalizePersonName(target.path) === regionName) return true
  return false
}
