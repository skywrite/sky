import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { subscribeNotebookChanges } from '../lib/notebookChanges.ts'
import { startWaiting, waiting } from '../offline/waiting.ts'
import { DayState } from './dayState.ts'
import { sendWaitingNow, showsDay } from './sendWaiting.ts'
import { withWaiting } from './waitingDay.ts'

/**
 * Initial reads, saves and watcher refreshes all land in one date-scoped snapshot. Changes still
 * waiting for the Mac are laid over it, and sent as soon as the Mac itself answers with the day.
 */
export function useDay(ymd: string | null, refreshKey?: string) {
  const state = useMemo(() => new DayState(ymd), [ymd])
  const answered = useSyncExternalStore(state.subscribe, state.snapshot)
  const changes = useSyncExternalStore(waiting.subscribe, waiting.snapshot)
  const day = useMemo(() => (answered ? withWaiting(answered, changes) : answered), [answered, changes])
  useEffect(() => {
    startWaiting()
    state.start()
    const off = subscribeNotebookChanges(state.notice)
    showsDay.add(state.applyView)
    return () => {
      showsDay.delete(state.applyView)
      off()
      state.stop()
    }
  }, [state])
  useEffect(() => state.refresh(), [state, refreshKey])
  // A day the Mac just gave means it is in reach: what waited goes out now.
  useEffect(() => {
    if (answered && !answered.saved && changes.some((change) => !change.problem)) void sendWaitingNow()
  }, [answered, changes])
  return { day, applyView: state.applyView }
}
