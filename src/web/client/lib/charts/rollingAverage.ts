export interface DatedObservation {
  date: string
  value: number | null
}

/**
 * Computes a trailing moving average aligned to a daily calendar series.
 *
 * - Averages only recorded numeric observations inside the trailing `windowDays`
 *   calendar window (inclusive of the current index); missing days are excluded,
 *   never treated as zero.
 * - Leaves days outside any active recording stretch as `null` when more than
 *   `maxGapDays` elapse since the last observation so long unlogged breaks stay
 *   visible as gaps instead of inventing a flat line.
 * - Requires at least `minPoints` observations in the window (and across the
 *   series) before emitting values, keeping sparse charts uncluttered.
 */
export function trailingAverage(
  points: readonly DatedObservation[],
  options: { windowDays?: number; minPoints?: number; maxGapDays?: number } = {},
): Array<number | null> {
  const windowDays = options.windowDays ?? 7
  const minPoints = options.minPoints ?? 2
  const maxGapDays = options.maxGapDays ?? windowDays

  let totalRecorded = 0
  for (const point of points) {
    if (point.value !== null && Number.isFinite(point.value)) totalRecorded++
  }
  if (totalRecorded < Math.max(3, minPoints)) {
    return points.map(() => null)
  }

  let lastRecordedIndex = -1
  return points.map((point, index) => {
    if (point.value !== null && Number.isFinite(point.value)) {
      lastRecordedIndex = index
    }
    if (lastRecordedIndex < 0 || index - lastRecordedIndex > maxGapDays) {
      return null
    }
    const start = Math.max(0, index - windowDays + 1)
    let sum = 0
    let count = 0
    for (let cursor = start; cursor <= index; cursor++) {
      const candidate = points[cursor]?.value
      if (candidate !== null && candidate !== undefined && Number.isFinite(candidate)) {
        sum += candidate
        count++
      }
    }
    if (count < minPoints) return null
    return sum / count
  })
}
