import { inPlace } from '../shell/inPlace.ts'
import { MadeIcon } from './MadeIcon.tsx'
import type { MadeCount } from './useMadeCount.ts'

/** Sky Made's row on a phone's Chat page, above the live chats: the sidebar's row, in reach of a thumb. */
export function ChatPageMade({ count, navigate }: { count: MadeCount; navigate: (to: string) => void }) {
  return (
    <div className="sky-list" data-icons>
      <a href="/made" className="sky-list-row" onClick={(event) => inPlace(event, () => navigate('/made'))}>
        <MadeIcon />
        <span className="sky-list-label">Sky Made</span>
        <span className="sky-list-value">{count.fresh > 0 ? `${count.fresh} new` : count.total}</span>
      </a>
    </div>
  )
}
