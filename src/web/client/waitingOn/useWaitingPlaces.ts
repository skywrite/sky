import { useCallback, useState } from 'react'
import type { WaitingReport, WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import type { Settled } from '../needsYou/dialog.ts'
import { keepPlaces } from '../needsYou/words.ts'

interface Places {
  report: WaitingReport
  rows: WaitingRow[]
  /** What was settled on this visit, by row */
  marks: Record<string, Settled | undefined>
}

/** The rows on the page. One settled here says so where it stood, in its own block, until the person leaves. */
export function useWaitingPlaces(report: WaitingReport) {
  const [places, setPlaces] = useState<Places>({ report, rows: report.rows, marks: {} })
  if (places.report !== report) {
    const settled = (id: string) => Boolean(places.marks[id])
    // What was asked about again is still owed, and the list now has it further down. Here it stays where it stood.
    const others = report.rows.filter(({ id }) => !settled(id))
    setPlaces({ report, marks: places.marks, rows: keepPlaces(places.rows, others, settled) })
  }
  const mark = useCallback((id: string, settled: Settled | undefined) => {
    setPlaces((now) => ({
      ...now,
      marks: { ...now.marks, [id]: settled },
      // Without its mark a row is what the list says it is.
      rows: settled
        ? now.rows
        : now.rows.flatMap((row) => (row.id === id ? now.report.rows.filter((r) => r.id === id) : [row])),
    }))
  }, [])
  return { rows: places.rows, marks: places.marks, mark }
}
