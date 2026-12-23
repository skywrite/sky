import { Cross, Tick } from '../day/day.tsx'
import type { NoticeState } from './useNotice.ts'

/**
 * What just happened, and Undo while it can still be taken back. It borrows the look of the notice a
 * deleted day file gets, so a delete reads the same wherever it is made. One that failed says why,
 * with nothing to undo.
 */
export function MadeNotice({ notice }: { notice: NoticeState }) {
  const { text, tone, undo } = notice
  return (
    <div className="sky-undo sky-doc-undo" data-failed={tone === 'failed' || undefined} role="status">
      {tone !== 'busy' && (
        <span className="sky-undo-tick" data-how={tone === 'kept' ? undefined : 'deleted'}>
          {tone === 'kept' ? <Tick /> : <Cross />}
        </span>
      )}
      <span className="sky-undo-text">{text}</span>
      {undo && (
        <button type="button" className="sky-undo-btn" onClick={undo}>
          Undo
        </button>
      )}
      {tone !== 'busy' && (
        <span className="sky-undo-track">
          <span className="sky-undo-fill" />
        </span>
      )}
    </div>
  )
}
