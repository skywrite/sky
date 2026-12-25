import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { ProfilePhoto } from '../../../service/handler/people/types.ts'

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

export interface ProfilePhotoGroup {
  key: string
  monthLabel: string
  placeLabel: string
  placeRef?: string
  items: ProfilePhoto[]
}

function parsePlainDate(ymd?: string): PlainDate | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return null
  try {
    return PlainDate.fromString(ymd.slice(0, 10))
  } catch {
    return null
  }
}

/** Formats `YYYY-MM-DD` as `Oct 2026` using nbdt `PlainDate` (never JS `Date`). */
export function formatPhotoMonth(ymd?: string): string {
  const date = parsePlainDate(ymd)
  if (!date) return ''
  const month = MONTHS_SHORT[date.month - 1]
  return month ? `${month} ${date.year}` : ''
}

/** Formats `YYYY-MM-DD` as `Oct 18` for subtle thumbnail hover context. */
export function formatPhotoShortDate(ymd?: string): string {
  const date = parsePlainDate(ymd)
  if (!date) return ''
  const month = MONTHS_SHORT[date.month - 1]
  return month ? `${month} ${date.day}` : ''
}

/** Trims a redundant trailing `, USA` or `, United States` for crisp section dividers. */
export function shortPlaceLabel(label?: string): string {
  const trimmed = (label ?? '').trim()
  if (!trimmed) return ''
  return trimmed.replace(/,\s*(?:USA|United States)$/i, '')
}

/**
 * Groups chronologically ordered profile photos into contiguous `(Month Year, Place)` sections
 * so trips and months naturally break under subtle dividers (e.g. `Oct 2026 · Burlington, VT`).
 */
export function groupProfilePhotos(photos: readonly ProfilePhoto[]): ProfilePhotoGroup[] {
  const groups: ProfilePhotoGroup[] = []
  let prevGroupKey: string | null = null
  for (const photo of photos) {
    const monthLabel = formatPhotoMonth(photo.date)
    const placeLabel = shortPlaceLabel(photo.placeLabel)
    const placeKey = (photo.placeRef ?? placeLabel).toLowerCase()
    const groupKey = `${monthLabel}::${placeKey}`
    const prev = groups.at(-1)
    if (prev && prevGroupKey === groupKey) {
      prev.items.push(photo)
    } else {
      prevGroupKey = groupKey
      groups.push({
        key: `${groupKey}#${groups.length}`,
        monthLabel: monthLabel || (placeLabel ? '' : 'Undated'),
        placeLabel,
        ...(photo.placeRef ? { placeRef: photo.placeRef } : {}),
        items: [photo],
      })
    }
  }
  return groups
}
