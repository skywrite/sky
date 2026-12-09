import { Cross } from '../day/day.tsx'

/**
 * The notice after a thing is taken off the list: what happened, and Undo while it can still be
 * put back. It borrows the look of the notice a deleted day file gets, so a delete reads the same
 * wherever it is made. A delete that failed says why, with nothing to undo.
 */
export function MadeRemoved({ text, onUndo }: { text: string; onUndo?: () => void }) {
  return (
    <div className="sky-undo sky-doc-undo" data-failed={onUndo ? undefined : 'true'} role="status">
      <span className="sky-undo-tick" data-how="deleted">
        <Cross />
      </span>
      <span className="sky-undo-text">{text}</span>
      {onUndo && (
        <button type="button" className="sky-undo-btn" onClick={onUndo}>
          Undo
        </button>
      )}
      <span className="sky-undo-track">
        <span className="sky-undo-fill" />
      </span>
    </div>
  )
}
