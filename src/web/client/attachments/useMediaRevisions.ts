import { useSyncExternalStore } from 'react'
import { mediaEditCount, subscribeToMediaRevisions } from './mediaRevision.ts'

/**
 * Re-render when any photo is edited in place, so a thumbnail whose address is built during
 * render picks up the photo's new revision and shows the new picture.
 */
export function useMediaRevisions(): number {
  return useSyncExternalStore(subscribeToMediaRevisions, mediaEditCount, mediaEditCount)
}
