import { referenceApi } from './api.ts'
import type { ReferenceItem } from './items.ts'

export interface ReferenceList {
  /** The ones kept or used last first; null until they have been read once */
  items: ReferenceItem[] | null
  error: string
}

/**
 * The reference files as this tab last read them. Sky Made, the page with all of them and every chat
 * look at the same list, so going from one to another never starts from nothing.
 */
let list: ReferenceList = { items: null, error: '' }
let readAt = Number.NEGATIVE_INFINITY
let sequence = 0
const listeners = new Set<() => void>()

const show = (next: ReferenceList) => {
  list = next
  for (const listener of listeners) listener()
}

export const currentReferences = (): ReferenceList => list

export function onReferencesChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Read the list again. A failed reading keeps what is on screen and says so; the next one clears it. */
export async function readReferences(): Promise<void> {
  const current = ++sequence
  readAt = performance.now()
  try {
    const { items } = await referenceApi<{ items: ReferenceItem[] }>('/list')
    if (current === sequence) show({ items, error: '' })
  } catch (problem) {
    if (current === sequence) show({ ...list, error: (problem as Error).message })
  }
}

/** Read it unless that was done a moment ago: every message box in a tab asks. */
export function refreshReferences(maxAgeMs: number): void {
  if (performance.now() - readAt > maxAgeMs) void readReferences()
}
