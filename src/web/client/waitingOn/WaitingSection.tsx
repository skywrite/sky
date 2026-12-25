import { useState } from 'react'
import type { WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import type { Settled } from '../needsYou/dialog.ts'
import { Line } from '../needsYou/Line.tsx'
import { WaitingRowLine } from './WaitingRowLine.tsx'

/** How many open rows a block shows before the rest waits behind one line */
const FEW = 6

/** One block of the page: its name, then its rows. */
export function WaitingSection({
  title,
  rows,
  marks,
  urgent,
  open,
  navigate,
}: {
  title: string
  rows: WaitingRow[]
  marks: Record<string, Settled | undefined>
  /** What the page asks the owner to look at first */
  urgent?: boolean
  open: (row: WaitingRow) => void
  navigate: (path: string) => void
}) {
  const [all, setAll] = useState(false)
  // Settled rows don't use up the places, so the next one moves up as each is done.
  const waiting = rows.filter(({ id }) => !marks[id])
  const cut = waiting.length > FEW ? rows.indexOf(waiting[FEW]!) : rows.length
  const first = urgent && waiting.find(({ nudged }) => !nudged)
  return (
    <section
      className="sky-ny-group"
      data-first={urgent || undefined}
      data-urgent={urgent || undefined}
      data-clear={(urgent && !first) || undefined}
    >
      <h2 className="sky-ny-ghead">{title}</h2>
      {(all ? rows : rows.slice(0, cut)).map((row) => (
        <WaitingRowLine
          key={row.id}
          row={row}
          settled={marks[row.id]}
          first={row === first}
          open={open}
          navigate={navigate}
        />
      ))}
      {waiting.length > FEW && (
        <Line open={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${waiting.length - FEW} more`}
        </Line>
      )}
    </section>
  )
}
