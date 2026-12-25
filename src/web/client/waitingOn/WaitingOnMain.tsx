import { useEffect } from 'react'
import { Glance } from '../needsYou/Glance.tsx'
import { Quiet } from '../needsYou/Quiet.tsx'
import { NEEDS_YOU_HREF } from '../needsYou/routes.ts'
import { useUnconnected } from '../needsYou/useUnconnected.ts'
import { inPlace } from '../shell/inPlace.ts'
import type { WaitingOn } from './useWaitingOn.ts'
import { WaitingList } from './WaitingList.tsx'
import '../needsYou/NeedsYouMain.css'
import './WaitingOnMain.css'

/**
 * Waiting On: what others owe the owner, so they can leave it alone. It reads like Needs You: one sentence
 * a row, when it is due, and a button only where the next move is the owner's.
 */
export function WaitingOnMain({
  open,
  waitingOn,
  navigate,
}: {
  /** The thing open over the list, from the address */
  open: string | null
  waitingOn: WaitingOn
  navigate: (to: string, replace?: boolean) => void
}) {
  const { report, unread, reload } = waitingOn
  useEffect(() => {
    document.title = 'sky · Waiting On'
  }, [])
  // A page with nothing on it says why: nobody owes anything, or Sky has nothing to read yet.
  const nothing = report && [report.rows, report.closed, report.failed].every((rows) => rows.length === 0)
  const unconnected = useUnconnected(nothing)
  return (
    <main className="sky-main">
      <div className="sky-scroll">
        <div className="sky-ny-col">
          <nav className="sky-ny-crumb" aria-label="Nearby pages">
            <a href="/" onClick={(event) => inPlace(event, () => navigate('/'))}>
              ‹ Today
            </a>
            <a href={NEEDS_YOU_HREF} onClick={(event) => inPlace(event, () => navigate(NEEDS_YOU_HREF))}>
              Needs You ›
            </a>
          </nav>
          {report && unconnected !== null ? (
            <WaitingList
              open={open}
              waitingOn={waitingOn}
              report={report}
              unconnected={unconnected}
              navigate={navigate}
            />
          ) : (
            <header className="sky-ny-head">
              <h1>Waiting On</h1>
              <Glance>{unread ? 'Sky couldn’t load what others owe you.' : 'Looking at what others owe you…'}</Glance>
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
