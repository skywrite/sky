import { type CSSProperties, useState } from 'react'
import type { Need } from '../../../service/handler/needsYou/types.ts'
import type { Settled } from './dialog.ts'
import { Line } from './Line.tsx'
import { Row } from './Row.tsx'

/** How many open rows a block shows before the rest waits behind one line */
const FEW = 6

/** One block of the page: its name, then its rows. */
export function Section({
  title,
  rows,
  marks,
  index,
  open,
  navigate,
}: {
  title: string
  rows: Need[]
  marks: Record<string, Settled | undefined>
  /** Its place among the blocks that unfold one after another */
  index: number
  open: (need: Need, picked?: number) => void
  navigate: (path: string) => void
}) {
  const [all, setAll] = useState(false)
  // Settled rows don't use up the places, so the next one moves up as each is done.
  const waiting = rows.filter(({ id }) => !marks[id])
  const cut = waiting.length > FEW ? rows.indexOf(waiting[FEW]!) : rows.length
  return (
    <section className="sky-ny-group" style={{ '--sky-ny-i': index } as CSSProperties}>
      <h2 className="sky-ny-ghead">{title}</h2>
      {(all ? rows : rows.slice(0, cut)).map((need) => (
        <Row key={need.id} need={need} settled={marks[need.id]} open={open} navigate={navigate} />
      ))}
      {waiting.length > FEW && (
        <Line open={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${waiting.length - FEW} more`}
        </Line>
      )}
    </section>
  )
}
