import { type RefObject, useEffect, useRef } from 'react'

/**
 * On a phone what is attached to a message stands in one row that is swiped. One that was just added
 * lands past its edge, so the row brings it into sight.
 */
export function useNewestInView(row: RefObject<HTMLElement | null>, items: readonly { url?: string }[]): void {
  const known = useRef<readonly unknown[]>([])
  useEffect(() => {
    const before = known.current
    known.current = items.map((item) => item.url ?? item)
    const added = known.current.findIndex((key) => !before.includes(key))
    const element = row.current
    // Several that arrive together, as a draft that is opened again does, start from the first.
    if (before.length === 0 || added < 0 || !element || element.scrollWidth <= element.clientWidth) return
    element.children[added]?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  })
}
