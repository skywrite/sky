import { type PlainDate, PlainDateTime } from './nbdt/mod.ts'

/** Calendar days from one day to another; negative when the second is earlier. */
export function daysBetween(from: PlainDate, to: PlainDate): number {
  const hours = new PlainDateTime({ date: from.ymd, time: '00:00' })
    .until(new PlainDateTime({ date: to.ymd, time: '00:00' }))
    .total('hours')
  return Math.round(hours / 24)
}
