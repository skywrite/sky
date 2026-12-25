import { Fragment, type ReactNode, useState } from 'react'
import { Line } from '../needsYou/Line.tsx'
import { OffPageRows } from '../needsYou/OffPageRows.tsx'
import { Quiet } from '../needsYou/Quiet.tsx'
import { QuietLink } from '../needsYou/QuietLink.tsx'
import { sinceLabel } from '../settings/settingsBlocks.tsx'
import type { WaitingOn } from './useWaitingOn.ts'

/** The page's foot: what is no longer on the list, and what keeps it. */
export function WaitingFoot({
  waitingOn: { report, check, bringBack },
  navigate,
}: {
  waitingOn: WaitingOn
  navigate: (path: string) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [trouble, setTrouble] = useState('')
  if (!report) return null
  const { closed, checked, looking, automation } = report

  const parts: { id: string; says: string; body: ReactNode }[] = []
  if (closed.length > 0)
    parts.push({
      id: 'closed',
      says: `${closed.length} came off the list this week`,
      body: <OffPageRows rows={closed} back="Bring back" bringBack={bringBack} navigate={navigate} />,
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
          <p>{trouble || 'Sky reads your messages, the mail you sent and your meeting notes.'}</p>
          <span />
          <Quiet
            small
            loading={looking}
            onClick={() => {
              setTrouble('')
              void check().catch((error: Error) => setTrouble(error.message))
            }}
          >
            Check now
          </Quiet>
        </div>
        <div className="sky-ny-log">
          <p>
            {!automation
              ? 'You deleted the automation that keeps this list. Sky only checks while this page is open.'
              : automation.active
                ? 'An automation keeps this list. Its rules are yours to change.'
                : 'The automation is paused. Sky only checks while this page is open.'}
          </p>
          <span />
          {automation && (
            <QuietLink small href={automation.href} navigate={navigate}>
              Open it
            </QuietLink>
          )}
        </div>
        <div className="sky-ny-log">
          <p>Sky can’t know what you were promised in person.</p>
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
