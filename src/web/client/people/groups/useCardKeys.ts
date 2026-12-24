import { useLayoutEffect, useMemo, useRef } from 'react'
import type { Card } from './draft.ts'

/** A partial name can become a different profile ID. Keep the visible card mounted for that correction.
 * Retain every known ID first, so a reordered list never trades two existing cards' identities. */
export function useCardKeys(cards: Card[], live: boolean) {
  const previous = useRef<{ ids: Map<string, number>; order: Card[]; next: number; live: boolean }>({
    ids: new Map(),
    order: [],
    next: 0,
    live: false,
  })
  const frame = useMemo(() => {
    const last = previous.current
    const ids = new Map<string, number>()
    const retained = new Set(cards.map((c) => c.id))
    let next = last.next
    for (const [index, card] of cards.entries()) {
      const old = last.order[index]
      const replaced = (live || last.live) && old && !retained.has(old.id)
      const slot = last.ids.get(card.id) ?? (replaced ? last.ids.get(old.id) : undefined)
      ids.set(card.id, slot ?? next++)
    }
    return { ids, order: cards, live, next }
  }, [cards, live])
  useLayoutEffect(() => {
    previous.current = frame
  }, [frame])
  return frame.ids
}
