import { Fragment, type ReactNode, useState } from 'react'
import { shortLabel } from '../day/dayFiles.tsx'
import { sinceLabel } from '../settings/settingsBlocks.tsx'
import { HandledRows } from './HandledRows.tsx'
import { Line } from './Line.tsx'
import { OffPageRows } from './OffPageRows.tsx'
import { Quiet } from './Quiet.tsx'
import type { NeedsYou } from './useNeedsYou.ts'

/**
 * The page's foot: what is not on the page, and why. Each part is a sentence that says who did what,
 * and its details open below it.
 */
export function Foot({
  needsYou: { report, check, bringBack },
  handledAbove,
  onAsk,
  navigate,
}: {
  needsYou: NeedsYou
  /** A clear day already shows what Sky handled, in a block of its own */
  handledAbove: boolean
  /** Opens a new chat with these words in its message box */
  onAsk: (words: string) => void
  navigate: (path: string) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [trouble, setTrouble] = useState('')
  if (!report) return null
  const { handled, aside, quiet, unread, checked, looking, promisesThrough } = report

  const parts: { id: string; says: string; body: ReactNode }[] = []
  if (handled.length > 0 && !handledAbove)
    parts.push({
      id: 'handled',
      says: `Sky answered ${handled.length} for you today`,
      body: <HandledRows handled={handled} navigate={navigate} />,
    })
  if (aside.length > 0)
    parts.push({
      id: 'aside',
      says: `You set ${aside.length} aside`,
      body: <OffPageRows rows={aside} back="Bring back" bringBack={bringBack} navigate={navigate} />,
    })
  if (quiet.length > 0)
    parts.push({
      id: 'quiet',
      says: quiet.length === 1 ? '1 message asks nothing of you' : `${quiet.length} messages ask nothing of you`,
      body: <OffPageRows rows={quiet} back="Add to list" bringBack={bringBack} navigate={navigate} />,
    })
  parts.push({
    id: 'checked',
    says: looking
      ? 'Sky is checking now'
      : checked
        ? `Sky checked ${sinceLabel(checked).toLowerCase()}`
        : 'Sky hasn’t checked yet',
    body: (
      <>
        <div className="sky-ny-log">
          <p>{trouble || 'Sky looks every five minutes while this page is open.'}</p>
          <span />
          <Quiet
            small
            loading={checking}
            onClick={() => {
              setChecking(true)
              setTrouble('')
              void check()
                .catch((error: Error) => setTrouble(error.message))
                .finally(() => setChecking(false))
            }}
          >
            Check now
          </Quiet>
        </div>
        {unread > 0 && (
          <div className="sky-ny-log">
            <p>
              {unread === 1
                ? 'One message is shown as it was written, because Sky couldn’t work out what it asks.'
                : `${unread} messages are shown as they were written, because Sky couldn’t work out what they ask.`}
            </p>
          </div>
        )}
        <div className="sky-ny-log">
          <p>
            {promisesThrough
              ? `Your promises come from your daily summaries, read up to ${shortLabel(promisesThrough)}.`
              : 'Your promises come from your daily summaries. There are none to read yet.'}
          </p>
        </div>
        <div className="sky-ny-log">
          <p>Sky can’t know what you promised in person.</p>
          <span />
          <Quiet small onClick={() => onAsk('I promised ')}>
            Tell Sky
          </Quiet>
        </div>
      </>
    ),
  })
  return (
    <footer className="sky-ny-foot">
      {parts.map(({ id, says, body }) => (
        <Fragment key={id}>
          <Line open={open === id} onClick={() => setOpen(open === id ? null : id)}>
            {says}
          </Line>
          {open === id && <div className="sky-ny-foot-body">{body}</div>}
        </Fragment>
      ))}
    </footer>
  )
}
