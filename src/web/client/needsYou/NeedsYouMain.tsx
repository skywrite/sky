import { useEffect } from 'react'
import { inPlace } from '../shell/inPlace.ts'
import { WAITING_ON_HREF } from '../waitingOn/routes.ts'
import { Glance } from './Glance.tsx'
import { NeedsList } from './NeedsList.tsx'
import { Quiet } from './Quiet.tsx'
import type { NeedsYou } from './useNeedsYou.ts'
import { useUnconnected } from './useUnconnected.ts'
import './NeedsYouMain.css'

/**
 * Needs You: what only the owner can settle, from every part of Sky. One sentence a row says who wants
 * what, when it is needed by, and the same quiet button opens it.
 */
export function NeedsYouMain({
  open,
  needsYou,
  navigate,
  onAsk,
}: {
  /** The thing open over the list, from the address */
  open: string | null
  needsYou: NeedsYou
  navigate: (to: string, replace?: boolean) => void
  /** Opens a new chat with these words in its message box */
  onAsk: (words: string) => void
}) {
  const { report, unread, reload } = needsYou
  useEffect(() => {
    document.title = 'sky · Needs You'
  }, [])
  // A page with nothing on it says why: everything is settled, or Sky has nothing to read yet.
  // During Sky's very first look it is still open which.
  const nothing =
    report &&
    !report.reading &&
    [report.items, report.aside, report.quiet, report.handled, report.failed].every((rows) => rows.length === 0)
  const unconnected = useUnconnected(nothing && report.looking && !report.checked ? null : nothing)
  return (
    <main className="sky-main">
      <div className="sky-scroll">
        <div className="sky-ny-col">
          <nav className="sky-ny-crumb" aria-label="Nearby pages">
            <a href="/" onClick={(event) => inPlace(event, () => navigate('/'))}>
              ‹ Today
            </a>
            <a href={WAITING_ON_HREF} onClick={(event) => inPlace(event, () => navigate(WAITING_ON_HREF))}>
              Waiting On ›
            </a>
          </nav>
          {report && unconnected !== null ? (
            <NeedsList
              open={open}
              needsYou={needsYou}
              report={report}
              unconnected={unconnected}
              navigate={navigate}
              onAsk={onAsk}
            />
          ) : (
            <header className="sky-ny-head">
              <h1>Needs You</h1>
              <Glance>{unread ? 'Sky couldn’t load what needs you.' : 'Looking at what needs you…'}</Glance>
              {unread && (
                <p className="sky-ny-next">
                  <Quiet onClick={() => void reload()}>Try again</Quiet>
                </p>
              )}
            </header>
          )}
        </div>
      </div>
    </main>
  )
}
