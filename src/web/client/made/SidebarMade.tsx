import { inPlace } from '../shell/inPlace.ts'
import { useMadeCount } from './useMadeCount.ts'
import './SidebarMade.css'

/**
 * Sky Made's row at the head of Chat's group in the sidebar. It says how much the page holds, or
 * how much of it was made since this browser last looked.
 */
export function SidebarMade({ active, navigate }: { active: boolean; navigate: (to: string) => void }) {
  const count = useMadeCount(true)
  const fresh = !active && count ? count.fresh : 0
  return (
    <div className="sky-side-made">
      <a
        href="/made"
        className="sky-thread sky-side-made-row"
        data-active={active}
        aria-current={active ? 'page' : undefined}
        onClick={(event) => inPlace(event, () => navigate('/made'))}
      >
        <span>Sky Made</span>
        {fresh > 0 ? (
          <span className="sky-meta" data-new="true">
            {fresh} new
          </span>
        ) : count && count.total > 0 ? (
          <span className="sky-meta">{count.total}</span>
        ) : null}
      </a>
    </div>
  )
}
