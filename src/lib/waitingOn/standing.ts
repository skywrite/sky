import { PlainDate, type PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { lastStep, type WaitingItem } from './types.ts'

/** The first day after this one that people work on. */
export function nextWorkday(day: string): string {
  let next = new PlainDate(day).addDays(1)
  while (next.dayOfWeek > 5) next = next.addDays(1)
  return next.ymd
}

export interface Standing {
  /** `off`: a day somebody named has passed. `quiet`: nobody named one, and there was no word for too long. */
  is: 'off' | 'quiet' | 'track'
  /** The day it comes up again, after a nudge or because the owner said so; null when it is up now */
  rests: string | null
}

/** Where something still owed stands right now. */
export function standingOf(item: WaitingItem, now: PlainDateTime): Standing {
  const today = now.plainDate.ymd
  const { due, check, hold } = item
  if (hold && today < hold) return { is: 'track', rests: hold }
  const { kind, at } = lastStep(item)
  const answers = kind === 'nudged' ? nextWorkday(at.slice(0, 10)) : null
  // A day without a time lasts until that day is over.
  const late = due !== null && (due.length > 10 ? due < now.toString().slice(0, 16) : due < today)
  const quiet = due === null && check !== null && check <= today
  return { is: late ? 'off' : quiet ? 'quiet' : 'track', rests: answers && today < answers ? answers : null }
}
