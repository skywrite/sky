import type { ReactNode } from 'react'
import { inPlace } from '../shell/inPlace.ts'
import { NEEDS_YOU_HREF } from './routes.ts'
import type { NeedsYou } from './useNeedsYou.ts'
import './SidebarNeedsYou.css'

/** Needs You's row under Today, with how many things are on it, and Waiting On below it. */
export function SidebarNeedsYou({
  needsYou: { report },
  active,
  navigate,
  children,
}: {
  needsYou: NeedsYou
  active: boolean
  navigate: (to: string) => void
  children?: ReactNode
}) {
  const count = report?.items.length ?? 0
  return (
    <div className="sky-side-needs">
      <a
        href={NEEDS_YOU_HREF}
        className="sky-thread"
        data-active={active}
        aria-current={active ? 'page' : undefined}
        onClick={(event) => inPlace(event, () => navigate(NEEDS_YOU_HREF))}
      >
        <span>Needs You</span>
        {count > 0 && <span className="sky-meta">{count}</span>}
      </a>
      {children}
    </div>
  )
}
