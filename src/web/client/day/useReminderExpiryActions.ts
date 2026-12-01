import { useEffect, useRef, useState } from 'react'
import { itemEditFields } from '../../../service/handler/day/editingTypes.ts'
import { dayItemKey } from '../../../service/handler/day/organizingTypes.ts'
import type { DayData, DayItem } from './day.tsx'

const UNDO_MS = 8000

export interface ReminderActionUndo {
  id: string
  route: string
  message: string
  text: string
}

export interface ReminderExpiryActions {
  busyKey: string | null
  undo: ReminderActionUndo | null
  error: string | null
  keep: (item: DayItem) => void
  moveToTodo: (item: DayItem) => void
  revert: () => void
  dismissUndo: () => void
  dismissError: () => void
}

/** Quick Keep (+N days) and Move to To-dos actions for expiring reminders, with 8-second Undo. */
export function useReminderExpiryActions(
  ymd: string,
  applyView: (view: DayData) => void,
  readOnly: boolean,
  dismissOtherUndo: () => void,
  otherUndo: unknown,
): ReminderExpiryActions {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [undo, setUndo] = useState<ReminderActionUndo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const currentDay = useRef(ymd)
  currentDay.current = ymd

  useEffect(() => {
    setBusyKey(null)
    setUndo(null)
    setError(null)
    pending.current = false
  }, [ymd, readOnly])

  useEffect(() => {
    if (otherUndo) setUndo(null)
  }, [otherUndo])

  useEffect(() => {
    if (!undo || busyKey || error) return
    const timer = setTimeout(() => setUndo(null), UNDO_MS)
    return () => clearTimeout(timer)
  }, [undo, busyKey, error])

  const keep = (item: DayItem) => {
    if (readOnly || pending.current || !ymd) return
    const key = dayItemKey(item)
    pending.current = true
    setBusyKey(key)
    setError(null)
    const requestId = crypto.randomUUID()
    void (async () => {
      try {
        const response = await fetch(`/day/${ymd}/item/reminder/keep`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            list: item.list,
            raw: item.raw,
            occurrence: item.occurrence,
            revision: item.revision,
            requestId,
          }),
        })
        const result = (await response.json().catch(() => ({}))) as {
          view?: DayData
          undo?: string
          undoRoute?: string
          message?: string
          error?: string
        }
        if (currentDay.current !== ymd) return
        if (!response.ok) {
          if (result.view) applyView(result.view)
          throw new Error(result.error ?? `Could not keep “${item.text}”. Try again.`)
        }
        if (result.view) applyView(result.view)
        dismissOtherUndo()
        if (result.undo) {
          setUndo({
            id: result.undo,
            route: result.undoRoute ?? 'reminder/keep/undo',
            message: result.message ?? 'Reminder kept',
            text: item.text,
          })
        }
      } catch (failure) {
        if (currentDay.current === ymd) {
          setError(failure instanceof Error ? failure.message : `Could not keep “${item.text}”. Try again.`)
        }
      } finally {
        if (currentDay.current === ymd) {
          pending.current = false
          setBusyKey(null)
        }
      }
    })()
  }

  const moveToTodo = (item: DayItem) => {
    if (readOnly || pending.current || !ymd) return
    const key = dayItemKey(item)
    pending.current = true
    setBusyKey(key)
    setError(null)
    const requestId = crypto.randomUUID()
    void (async () => {
      try {
        const fields = itemEditFields(item)
        let category = 'Personal'
        try {
          const suggestion = await fetch(`/day/${ymd}/item/category`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: fields.text }),
          })
          if (suggestion.ok) {
            const parsed = (await suggestion.json().catch(() => null)) as { category?: string | null } | null
            if (parsed?.category === 'Professional' || parsed?.category === 'Personal') {
              category = parsed.category
            }
          }
        } catch {
          /* Missing credentials or offline: default cleanly to Personal. */
        }
        if (currentDay.current !== ymd) return

        const response = await fetch(`/day/${ymd}/item/edit`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            list: item.list,
            raw: item.raw,
            occurrence: item.occurrence,
            revision: item.revision,
            text: fields.text,
            kind: 'todos',
            category,
            time: '',
            requestId,
          }),
        })
        const result = (await response.json().catch(() => ({}))) as {
          view?: DayData
          undo?: string
          error?: string
        }
        if (currentDay.current !== ymd) return
        if (!response.ok) {
          if (result.view) applyView(result.view)
          throw new Error(result.error ?? `Could not move “${item.text}” to To-dos. Try again.`)
        }
        if (result.view) applyView(result.view)
        dismissOtherUndo()
        if (result.undo) {
          setUndo({
            id: result.undo,
            route: 'edit/undo',
            message: `Moved to ${category} To-dos`,
            text: item.text,
          })
        }
      } catch (failure) {
        if (currentDay.current === ymd) {
          setError(failure instanceof Error ? failure.message : `Could not move “${item.text}” to To-dos. Try again.`)
        }
      } finally {
        if (currentDay.current === ymd) {
          pending.current = false
          setBusyKey(null)
        }
      }
    })()
  }

  const revert = () => {
    if (!undo || readOnly || pending.current || !ymd) return
    const held = undo
    pending.current = true
    setBusyKey(held.id)
    setUndo(null)
    setError(null)
    void (async () => {
      try {
        const response = await fetch(`/day/${ymd}/item/${held.route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: held.id }),
        })
        const result = (await response.json().catch(() => ({}))) as DayData & { error?: string }
        if (currentDay.current !== ymd) return
        if (!response.ok) throw new Error(result.error ?? 'Could not undo. Try again.')
        applyView(result)
      } catch (failure) {
        if (currentDay.current === ymd) {
          setError(failure instanceof Error ? failure.message : 'Could not undo. Try again.')
        }
      } finally {
        if (currentDay.current === ymd) {
          pending.current = false
          setBusyKey(null)
        }
      }
    })()
  }

  return {
    busyKey,
    undo: readOnly ? null : undo,
    error,
    keep,
    moveToTodo,
    revert,
    dismissUndo: () => setUndo(null),
    dismissError: () => setError(null),
  }
}
