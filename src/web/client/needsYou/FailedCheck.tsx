import { useState } from 'react'
import type { NeedsYouReport } from '../../../service/handler/needsYou/types.ts'
import { Quiet } from './Quiet.tsx'
import { QuietLink } from './QuietLink.tsx'

/** Names what Sky could not read and offers the fix. The page never calls a day clear above it. */
export function FailedCheck({
  failed,
  check,
  navigate,
}: {
  failed: NeedsYouReport['failed']
  check: () => Promise<void>
  navigate: (path: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const fix = failed.find(({ href }) => href)
  return (
    <div className="sky-ny-notice" role="alert">
      <div>
        {failed.map(({ says }) => (
          <p key={says}>
            <b>{says}</b>
          </p>
        ))}
        {tried && <p>Tried again just now, with the same result.</p>}
      </div>
      <div className="sky-ny-notice-acts">
        {fix && <QuietLink href={fix.href!} navigate={navigate}>{`Reconnect ${fix.source}`}</QuietLink>}
        <Quiet
          loading={busy}
          onClick={() => {
            setBusy(true)
            setTried(false)
            // A check that works takes this notice away. Out of reach altogether, it stays as it is.
            void check()
              .catch(() => undefined)
              .finally(() => {
                setBusy(false)
                setTried(true)
              })
          }}
        >
          Try again
        </Quiet>
      </div>
    </div>
  )
}
