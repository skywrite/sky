import { PlainDate } from '#universal/dates/nbdt/mod.ts'

/**
 * Boundary adapter for third-party chart libraries (@bklit/ui, d3-scale) that
 * require native JS Date instances on time scales.
 *
 * Uses local noon (12:00) so DST transitions and UTC offsets can never shift a
 * calendar date onto the previous or next day. Convert back to PlainDate
 * immediately when reading dates out of chart callbacks.
 */
export function plainDateToChartDate(date: string | PlainDate): Date {
  const plain = typeof date === 'string' ? new PlainDate(date) : date
  return new Date(plain.year, plain.month - 1, plain.day, 12, 0, 0, 0)
}

/** Converts a chart boundary JS Date back to a validated nbdt PlainDate. */
export function chartDateToPlainDate(date: Date): PlainDate {
  return new PlainDate(date.getFullYear(), date.getMonth() + 1, date.getDate())
}
