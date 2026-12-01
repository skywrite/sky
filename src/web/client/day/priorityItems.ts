import type { PriorityGroup } from '#lib/nbfs/priorityOrder.ts'
import type { DayItem } from './day.tsx'

export const isTodoItem = (item: Pick<DayItem, 'list'>) =>
  /^(?:.*\s)?(?:todos|commitments|incomplete)$/i.test(item.list)
export const priorityGroupOf = (item: Pick<DayItem, 'list'>): PriorityGroup | null =>
  isTodoItem(item) ? 'todos' : /^reminders$/i.test(item.list) ? 'reminders' : null
/**
 * A to-do with a time is a commitment: it always sits above the to-dos without one, whatever their priorities,
 * and the timed ones follow the clock. Extended hours count past midnight: 25:30 comes after 23:00.
 */
export const isTimedTodo = (item: Pick<DayItem, 'list' | 'time'>) => Boolean(item.time) && isTodoItem(item)
export const isExpiringReminder = (item: Pick<DayItem, 'list' | 'expiry'>) =>
  /^reminders$/i.test(item.list) && Boolean(item.expiry?.soon)
const clock = (item: Pick<DayItem, 'list' | 'time'>) => {
  if (!isTimedTodo(item)) return 0
  const [hours, minutes] = item.time!.split(':').map(Number)
  return hours * 60 + minutes
}
const expiryOrder = (item: Pick<DayItem, 'list' | 'expiry'>) =>
  isExpiringReminder(item) ? (item.expiry?.expiresAtMs ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER
/** Rows reorder only among their own kind, so a drag never crosses timed to-do or expiring-reminder tiers. */
export const organizeGroup = (item: DayItem) =>
  isTodoItem(item)
    ? `todos-${item.done ? 'completed' : 'open'}${item.time ? '-timed' : ''}`
    : isExpiringReminder(item)
      ? 'Reminders-expiring'
      : item.list

/** Presentation only: each item retains its original list and occurrence for writes and Undo. */
export function priorityItems(
  items: DayItem[],
  isDone: (item: DayItem) => boolean,
): { open: DayItem[]; completed: DayItem[] } {
  const open: DayItem[] = []
  const completed: DayItem[] = []
  for (const item of items) (isDone(item) ? completed : open).push(item)
  const byPriority = (a: DayItem, b: DayItem) =>
    Number(isTimedTodo(b)) - Number(isTimedTodo(a)) ||
    clock(a) - clock(b) ||
    Number(isExpiringReminder(b)) - Number(isExpiringReminder(a)) ||
    expiryOrder(a) - expiryOrder(b) ||
    (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER)
  open.sort(byPriority)
  completed.sort(byPriority)
  return { open, completed }
}
