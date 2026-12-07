import { KindGlyph } from './KindGlyph.tsx'
import { kindFacts } from './kinds.ts'

/**
 * The square at the head of a row, in the kind's tint. A thing still being made breathes like a
 * working chat's dot; one whose making stopped shows a mark.
 */
export function KindTile({ kind, state }: { kind: string; state?: 'working' | 'failed' }) {
  if (state === 'working') {
    return (
      <span className="sky-made-tile" data-state="working" aria-hidden="true">
        <span />
      </span>
    )
  }
  if (state === 'failed') {
    return (
      <span className="sky-made-tile" data-state="failed" aria-hidden="true">
        <KindGlyph kind="failed" />
      </span>
    )
  }
  return (
    <span className="sky-made-tile" data-tint={kindFacts(kind).tint} aria-hidden="true">
      <KindGlyph kind={kind} />
    </span>
  )
}
