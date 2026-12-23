import { useEffect, useSyncExternalStore } from 'react'
import {
  currentReferences,
  onReferencesChanged,
  readReferences,
  type ReferenceList,
  refreshReferences,
} from './list.ts'

/** While a page is in view its list is read this often; a chat reads it once. */
const FOLLOW_MS = 15_000
/** While Sky draws pages the list is read more often, so the pictures land soon. */
const DRAWING_MS = 1_000
const FRESH_MS = 5_000

/** The reference files, kept up to date while `follow` is on and the page is in view. */
export function useReferences(follow: boolean): ReferenceList {
  const list = useSyncExternalStore(onReferencesChanged, currentReferences)
  const drawing = list.items?.some((item) => item.drawing) ?? false
  useEffect(() => refreshReferences(FRESH_MS), [])
  useEffect(() => {
    if (!follow && !drawing) return
    const refresh = () => {
      if (document.visibilityState === 'visible') void readReferences()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = setInterval(refresh, drawing ? DRAWING_MS : FOLLOW_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      clearInterval(timer)
    }
  }, [follow, drawing])
  return list
}
