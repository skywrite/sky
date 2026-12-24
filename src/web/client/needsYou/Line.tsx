import type { ReactNode } from 'react'
import { Chevron } from './Chevron.tsx'

/** A plain sentence at the page's foot. Pressing it opens what it talks about, right below. */
export function Line({ open, onClick, children }: { open: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="sky-ny-line" aria-expanded={open} onClick={onClick}>
      <span>{children}</span>
      <Chevron />
    </button>
  )
}
