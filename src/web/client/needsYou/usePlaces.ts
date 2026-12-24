import { useCallback, useState } from 'react'
import { holdsOnly, piecesOf } from '../../../service/handler/needsYou/pieces.ts'
import type { Need, NeedsYouReport, Piece } from '../../../service/handler/needsYou/types.ts'
import type { Settled } from './dialog.ts'
import { keepPlaces } from './words.ts'

interface Places {
  report: NeedsYouReport
  rows: Need[]
  /** What was settled on this visit, by row, and what the row was about then */
  marks: Record<string, Settled & { pieces: Piece[] }>
}

/** A row that comes back with something new in it no longer reads as settled. */
function current(marks: Places['marks'], items: Need[]): Places['marks'] {
  return Object.fromEntries(
    Object.entries(marks).filter(([id, { pieces }]) => {
      const item = items.find((need) => need.id === id)
      return !item || holdsOnly(item, pieces)
    }),
  )
}

/** The rows on the page. One settled here says so where it stood until the person leaves. */
export function usePlaces(report: NeedsYouReport) {
  const [places, setPlaces] = useState<Places>({ report, rows: report.items, marks: {} })
  if (places.report !== report) {
    const marks = current(places.marks, report.items)
    setPlaces({ report, marks, rows: keepPlaces(places.rows, report.items, (id) => id in marks) })
  }
  const settle = useCallback((need: Need, mark: Settled) => {
    setPlaces((now) => ({ ...now, marks: { ...now.marks, [need.id]: { ...mark, pieces: piecesOf(need) } } }))
  }, [])
  const reopen = useCallback((id: string) => {
    setPlaces((now) => {
      const { [id]: _, ...marks } = now.marks
      return { ...now, marks }
    })
  }, [])
  return { rows: places.rows, marks: places.marks as Record<string, Settled | undefined>, settle, reopen }
}
