import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Chevron } from './Chevron.tsx'
import { useChanged } from './useChanged.ts'
import { type Counts, countWord } from './words.ts'

/** How long the last featured row stands settled before the rest comes up */
const PAUSE_MS = 1100

/** The rest unfolds automatically once all agent requests and urgent items are settled. */
export function Fold({
  folds,
  counts,
  openInside,
  busy,
  children,
}: {
  /** A featured section appears above this list. */
  folds: boolean
  counts: Counts
  /** The thing that is open is in here */
  openInside: boolean
  /** Something is open over the page, so nothing moves behind it */
  busy: boolean
  children: ReactNode
}) {
  const { rest, until } = counts
  const featured = counts.urgent + (counts.agents ?? 0)
  const [shown, setShown] = useState(!folds || featured === 0 || openInside)
  // Only a press moves things: a page that arrives unfolded just is.
  const [moved, setMoved] = useState(false)
  if (openInside && !shown) setShown(true)
  const reveal = (next: boolean) => {
    setMoved(true)
    setShown(next)
  }
  const carried = useRef(featured === 0)
  useEffect(() => {
    if (featured > 0) {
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
  }, [folds, featured, shown, busy])
  // The count steps into place when it changes, never on arrival.
  const restMoved = useChanged(rest)
  return (
    <>
      {folds && (
        // Once the rest is all that is left, this bar steps out.
        <div className="sky-ny-fold" data-gone={(featured === 0 && shown) || undefined}>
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
