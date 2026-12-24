import type { NeedDue } from '../../../service/handler/needsYou/types.ts'

/** The moment something is needed by. The one to start with has a dot that breathes three times, then rests. */
export function Due({ due, first }: { due?: NeedDue; first?: boolean }) {
  return (
    <span className="sky-ny-when" data-tone={due?.tone ?? (first ? 'soon' : undefined)}>
      {first && <i className="sky-ny-now" aria-hidden="true" />}
      {due?.text}
    </span>
  )
}
