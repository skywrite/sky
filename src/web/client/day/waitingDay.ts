/**
 * The day with the changes still waiting for the Mac shown as made, and the way a row's tick or a
 * new row becomes one of those changes while the Mac is out of reach.
 *
 * The Mac's answer (or its saved copy) is never edited: the waiting changes are laid over it each
 * time, so a change that is sent, taken back or refused simply stops being laid over.
 */

import { dayItemKey } from '../../../service/handler/day/organizingTypes.ts'
import type { DayPlanInput } from '../../../service/handler/day/planningTypes.ts'
import type { Waiting, WaitingChange, WaitingRow } from '../offline/waiting.ts'
import type { DayData, DayItem } from './day.tsx'

/** The heading the Mac files a new row under. */
export function listOf(input: DayPlanInput): string {
  if (input.kind === 'reminders') return 'Reminders'
  return `${input.category} ${input.kind === 'complete' ? 'Complete' : input.kind === 'todos' ? 'Todos' : 'Commitments'}`
}

/** A row as the Mac addresses it. */
export function rowOf(item: DayItem): WaitingRow {
  return {
    list: item.list,
    raw: item.raw,
    ...(item.occurrence === undefined ? {} : { occurrence: item.occurrence }),
    ...(item.revision ? { revision: item.revision } : {}),
    text: item.text,
  }
}

/** The day with its waiting changes shown as made. A refused change, or one for another day, is left out. */
export function withWaiting(view: DayData, changes: readonly WaitingChange[]): DayData {
  const mine = changes.filter((change) => change.ymd === view.day.ymd && !change.problem)
  if (mine.length === 0) return view
  const record = {
    ...view.record,
    mostImportant: [...view.record.mostImportant],
    commitments: [...view.record.commitments],
    todos: [...view.record.todos],
    reminders: [...view.record.reminders],
    done: [...view.record.done],
  }
  const plan = [record.mostImportant, record.commitments, record.todos, record.reminders]
  for (const change of mine) {
    if (change.op === 'add') {
      const { input } = change
      const rows =
        input.kind === 'reminders'
          ? record.reminders
          : input.kind === 'complete'
            ? record.done
            : input.kind === 'todos'
              ? record.todos
              : record.commitments
      const list = listOf(input)
      // Repeated words stay apart the way the Mac keeps them: by how many of them came before.
      const occurrence = rows.filter((row) => row.list === list && row.raw === input.text).length
      rows.push({
        text: input.text,
        done: Boolean(change.done),
        category: input.kind === 'reminders' ? null : input.category,
        time: input.time ?? null,
        link: null,
        list,
        raw: input.text,
        ...(occurrence ? { occurrence } : {}),
        waiting: change.id,
        added: true,
      })
      continue
    }
    const key = dayItemKey(change.row)
    for (const rows of plan) {
      const at = rows.findIndex((row) => dayItemKey(row) === key)
      if (at < 0) continue
      if (change.op === 'clear') rows.splice(at, 1)
      else rows[at] = { ...rows[at]!, done: change.done, waiting: change.id }
      break
    }
  }
  return { ...view, record }
}

/** Puts back what a change kept for the Mac did. */
export type TakeBack = () => Promise<void>

/** What a tick or a new row does while the Mac is out of reach. Each resolves to null when it could not be kept. */
export interface AwayActions {
  /** Tick a row, or untick it */
  tick(item: DayItem): Promise<TakeBack | null>
  /** Tick a reminder, which clears it */
  clear(item: DayItem): Promise<TakeBack | null>
  /** A new row; `id` is the request id the Mac will know a repeat by */
  add(input: DayPlanInput, id: string): Promise<TakeBack | null>
}

export function awayActions(waiting: Waiting, ymd: string): AwayActions {
  const kept = async (work: () => Promise<TakeBack>): Promise<TakeBack | null> => {
    try {
      return await work()
    } catch {
      // The list could not be written on this device; the row goes back to how it was.
      return null
    }
  }
  const changeOn = (item: DayItem) =>
    item.waiting ? waiting.snapshot().find((change) => change.id === item.waiting) : undefined
  return {
    tick: (item) =>
      kept(async () => {
        const earlier = changeOn(item)
        if (earlier?.op === 'add') {
          // A row not sent yet carries its own tick, so it is sent as one new row and then ticked.
          const done = !earlier.done
          await waiting.amend(earlier.id, (change) => (change.op === 'add' ? { ...change, done } : change))
          return () =>
            waiting.amend(earlier.id, (change) => (change.op === 'add' ? { ...change, done: !done } : change))
        }
        if (earlier?.op === 'tick') {
          // Ticked and unticked again is what the Mac already has: nothing is left to send.
          await waiting.drop(earlier.id)
          return () => waiting.put(earlier)
        }
        const change: WaitingChange = { id: crypto.randomUUID(), ymd, op: 'tick', done: !item.done, row: rowOf(item) }
        await waiting.put(change)
        return () => waiting.drop(change.id)
      }),
    clear: (item) =>
      kept(async () => {
        const earlier = changeOn(item)
        if (earlier?.op === 'add') {
          // A reminder added and cleared before it was sent never needs to reach the Mac.
          await waiting.drop(earlier.id)
          return () => waiting.put(earlier)
        }
        const change: WaitingChange = { id: crypto.randomUUID(), ymd, op: 'clear', row: rowOf(item) }
        await waiting.put(change)
        return () => waiting.drop(change.id)
      }),
    add: (input, id) =>
      kept(async () => {
        await waiting.put({ id, ymd, op: 'add', input })
        return () => waiting.drop(id)
      }),
  }
}
