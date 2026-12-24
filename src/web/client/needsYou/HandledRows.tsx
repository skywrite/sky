import type { NeedsYouReport } from '../../../service/handler/needsYou/types.ts'
import { Names } from './Names.tsx'

/** The replies Sky sent by itself today, and why it did. They are sent, so nothing here takes them back. */
export function HandledRows({
  handled,
  navigate,
}: {
  handled: NeedsYouReport['handled']
  navigate: (path: string) => void
}) {
  return handled.map(({ key, at, line, why }) => (
    <div className="sky-ny-log" data-timed key={key}>
      <time>{at}</time>
      <p>
        <Names line={line} navigate={navigate} />
      </p>
      <span className="sky-ny-log-rule">{why}</span>
    </div>
  ))
}
