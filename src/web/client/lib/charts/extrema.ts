export interface ExtremaCandidate {
  date: Date
  value: number | null
  formattedValue: string
}

export interface VisibleExtrema<T extends ExtremaCandidate> {
  min: T & { value: number }
  max: T & { value: number }
}

/**
 * Finds the minimum and maximum recorded points inside the visible time window.
 *
 * - Ignores missing (`null`) entries.
 * - Ties prefer the more recent observation so callouts highlight the latest
 *   peak or trough.
 * - Returns `null` when fewer than two observations are visible or when every
 *   visible observation has the same value.
 */
export function findVisibleExtrema<T extends ExtremaCandidate>(
  rows: readonly T[],
  xDomain?: [Date, Date],
): VisibleExtrema<T> | null {
  const minTime = xDomain ? xDomain[0].getTime() : -Infinity
  const maxTime = xDomain ? xDomain[1].getTime() : Infinity

  let min: (T & { value: number }) | null = null
  let max: (T & { value: number }) | null = null
  let count = 0

  for (const row of rows) {
    if (row.value === null || !Number.isFinite(row.value)) continue
    const t = row.date.getTime()
    if (t < minTime || t > maxTime) continue
    count++
    const candidate = row as T & { value: number }
    if (!min || candidate.value <= min.value) min = candidate
    if (!max || candidate.value >= max.value) max = candidate
  }

  if (count < 2 || !min || !max || min.value === max.value) return null
  return { min, max }
}
