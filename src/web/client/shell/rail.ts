import { useEffect, useState } from 'react'

/**
 * The rail beside a page — a document's Details, a day's — and how it
 * opens: a third column on a wide window, remembered across visits; an
 * overlay on a narrow one, opened from the chevron at the header's end and
 * closed by the rail's own chevron, by Escape, or by turning the page. One
 * rule for every rail, so the explorer and the day agree.
 */

const RAIL_KEY = 'sky-rail'
const NARROW = '(max-width: 1180px)'

/** Whether the window is too narrow for a third column — then the rail is an overlay. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches)
  useEffect(() => {
    const query = window.matchMedia(NARROW)
    const update = () => setNarrow(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return narrow
}

/** The rail's wide-screen preference: shown unless closed once. */
function railRemembered(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) !== 'closed'
  } catch {
    return true
  }
}

export interface Rail {
  open: boolean
  /** Folds the rail or brings it back: the overlay on a narrow window, the remembered column on a wide one. */
  toggle: () => void
  /** Brings the overlay up for something just picked. On a wide window the remembered choice stands. */
  show: () => void
}

/**
 * The rail's state for one page. `resetKey` closes the overlay when it
 * changes — a new file, another day — so a narrow window never carries
 * one page's rail onto the next.
 */
export function useRail(resetKey: unknown): Rail {
  const narrow = useNarrow()
  const [wide, setWide] = useState(railRemembered)
  const [overlay, setOverlay] = useState(false)
  const open = narrow ? overlay : wide
  const toggle = () => {
    if (narrow) setOverlay((was) => !was)
    else {
      setWide((was) => {
        try {
          localStorage.setItem(RAIL_KEY, was ? 'closed' : 'open')
        } catch {
          // Then the choice lasts for this visit only.
        }
        return !was
      })
    }
  }
  useEffect(() => {
    if (!narrow || !overlay) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOverlay(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow, overlay])
  useEffect(() => {
    setOverlay(false)
  }, [resetKey])
  return { open, toggle, show: () => narrow && setOverlay(true) }
}
