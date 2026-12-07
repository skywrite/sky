import { inPlace } from '../shell/inPlace.ts'
import type { MadeAttempt } from './items.ts'
import { kindFacts } from './kinds.ts'
import { KindTile } from './KindTile.tsx'

/**
 * A thing still being made, or one whose making stopped. Either way the chat is where it is
 * watched, stopped or tried again, so the row leads there; a stopped one can also be cleared.
 */
export function MadeAttemptRow({
  attempt,
  state,
  navigate,
  onDismiss,
}: {
  attempt: MadeAttempt
  state: 'working' | 'failed'
  navigate: (to: string) => void
  onDismiss?: () => void
}) {
  const chat = `/thread/${encodeURIComponent(attempt.thread)}?returnTo=chat`
  return (
    <div className="sky-made-row">
      <KindTile kind={attempt.kind} state={state} />
      <div className="sky-made-text">
        <span className="sky-made-line">
          <span className="sky-made-title">{attempt.title}</span>
          <span className="sky-made-kind">{kindFacts(attempt.kind).word}</span>
        </span>
        <span className="sky-made-status">
          <span className="sky-made-ask" data-state={state}>
            {attempt.line}
          </span>
          <a className="sky-showlink" href={chat} onClick={(event) => inPlace(event, () => navigate(chat))}>
            Open the chat
          </a>
          {onDismiss && (
            <button type="button" className="sky-showlink" onClick={onDismiss}>
              Dismiss
            </button>
          )}
        </span>
      </div>
    </div>
  )
}
