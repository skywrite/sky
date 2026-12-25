import { PlainDate } from './nbdt/mod.ts'

/** A deadline as Sky keeps it: a day, or a day with a time. */
export const DUE = /^(\d{4}-\d{2}-\d{2})(?: ([01]\d|2[0-3]):([0-5]\d))?$/

/** A real day, with a time of that day or none. Anything else a model wrote is no deadline. */
export function dueOf(value: string | null | undefined): string | null {
  const match = DUE.exec(value?.trim() ?? '')
  if (!match) return null
  try {
    return new PlainDate(match[1]!).ymd === match[1] ? match[0] : null
  } catch {
    return null
  }
}
