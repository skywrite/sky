import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Chevron } from './Chevron.tsx'
import { useChanged } from './useChanged.ts'
import { type Counts, countWord } from './words.ts'

/** How long the last urgent row stands settled before the rest comes up */
const PAUSE_MS = 1100

/**
 * Everything that can wait. While something can't, it stays folded under one line until it is asked for,
 * and it unfolds by itself once nothing urgent is left.
 */
export function Fold({
  folds,
  counts,
  openInside,
  busy,
  children,
}: {
  /** There is something urgent above it, so it folds at all */
  folds: boolean
  counts: Counts
  /** The thing that is open is in here */
  openInside: boolean
  /** Something is open over the page, so nothing moves behind it */
  busy: boolean
  children: ReactNode
}) {
  const { urgent, rest, until } = counts
  const [shown, setShown] = useState(!folds || urgent === 0 || openInside)
  // Only a press moves things: a page that arrives unfolded just is.
  const [moved, setMoved] = useState(false)
  if (openInside && !shown) setShown(true)
  const reveal = (next: boolean) => {
    setMoved(true)
    setShown(next)
  }
  const carried = useRef(urgent === 0)
  useEffect(() => {
    if (urgent > 0) {
      carried.current = false
      return
    }
    if (!folds || carried.current || busy) return
    if (shown) {
      carried.current = true
      return
    }
    const timer = setTimeout(() => {
      carried.current = true
      reveal(true)
    }, PAUSE_MS)
    return () => clearTimeout(timer)
  }, [folds, urgent, shown, busy])
  // The count steps into place when it changes, never on arrival.
  const restMoved = useChanged(rest)
  return (
    <>
      {folds && (
        // With nothing urgent left the rest is simply the page, and this bar steps out.
        <div className="sky-ny-fold" data-gone={(urgent === 0 && shown) || undefined}>
          <div className="sky-ny-fold-in">
            <button
              type="button"
              className="sky-ny-bar"
              aria-expanded={shown}
              aria-controls="sky-ny-rest"
              onClick={() => reveal(!shown)}
            >
              <span>
                {rest === 0 ? (
                  'Nothing else needs you.'
                ) : (
                  <>
                    <span key={rest} className="sky-ny-count" data-moved={restMoved || undefined}>
                      {countWord(rest)}
                    </span>
                    {` more can wait${until ? ` until ${until}` : ''}.`}
                  </>
                )}
              </span>
              <Chevron />
            </button>
          </div>
        </div>
      )}
      <div
        className="sky-ny-more"
        id="sky-ny-rest"
        data-fold={folds || undefined}
        data-open={!folds || shown || undefined}
        data-moved={moved || undefined}
      >
        <div className="sky-ny-more-in" inert={folds && !shown}>
          {children}
        </div>
      </div>
    </>
  )
}
