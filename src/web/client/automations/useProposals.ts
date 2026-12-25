import { useState } from 'react'
import type { DraftWire } from './automations.tsx'

/** Editing invalidates approval immediately. Only a new validated preview can become actionable again. */
export function useProposals() {
  const [versions, set] = useState<DraftWire[]>([])
  const [visible, show] = useState(false)
  function preview(draft: DraftWire | null) {
    show(!!draft)
    if (draft) set((past) => (past.at(-1)?.contents === draft.contents ? past : [...past, draft]))
  }
  function discard() {
    show(false)
    set([])
  }
  return { draft: visible ? versions.at(-1) : undefined, earlier: versions.slice(0, -1), preview, discard }
}
