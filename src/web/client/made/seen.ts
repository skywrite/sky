/**
 * What this browser has already seen on Sky Made: the making time of the newest thing the page has
 * shown. Anything made after it counts as new, in the sidebar and beside its title, until the page
 * is opened again. A browser that has never opened the page has nothing new: the first visit sets
 * the mark instead of calling the whole list new.
 */
const KEY = 'sky-made-seen'
const CHANGED = 'sky:made-seen'

type SeenStorage = Pick<Storage, 'getItem' | 'setItem'>

function storage(): SeenStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readSeen(from: SeenStorage | null = storage()): string | null {
  try {
    return from?.getItem(KEY) ?? null
  } catch {
    return null
  }
}

/** Move the mark forward to `created`; an older time never moves it back. */
export function markSeen(created: string, to: SeenStorage | null = storage()): void {
  const seen = readSeen(to)
  if (seen !== null && created <= seen) return
  try {
    to?.setItem(KEY, created)
  } catch {
    // Then the mark lasts for this visit only.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED))
}

/** Making times are `YYYY-MM-DD HH:MM:SS`, so the later one sorts after. */
export function isFresh(created: string, seen: string | null): boolean {
  return seen !== null && created > seen
}

/** Hear the mark move, in this tab or another. */
export function onSeenChanged(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) listener()
  }
  window.addEventListener(CHANGED, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGED, listener)
    window.removeEventListener('storage', onStorage)
  }
}
