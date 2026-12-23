import { Drawer } from '@mantine/core'
import { type ReactNode, useEffect, useState } from 'react'
import type { Rail } from '../shell/rail.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { MadeNotice } from './MadeNotice.tsx'
import { AddFiles } from './reference/AddFiles.tsx'
import type { AddFiles as Adding } from './reference/useAddFiles.ts'
import type { NoticeState } from './useNotice.ts'
import './MadeFrame.css'

export interface MadeFrameProps {
  /** The pages this one sits in. A phone leaves out the far ones. */
  crumbs: { label: string; far?: boolean; onClick: () => void }[]
  /** This page's own name, last in the path */
  name: string
  /** A button for the page as a whole, at the end of its name's line */
  action?: ReactNode
  /** What the side panel shows, if anything */
  side: ReactNode
  /** Something was picked by hand, which on a phone opens the sheet */
  asked: boolean
  onClose: () => void
  rail: Rail
  /** Files can be dropped anywhere on the page, and are kept in Reference Files */
  adding: Adding
  dropWords: string
  notice: NoticeState | null
  children: ReactNode
}

/**
 * The frame Sky Made and the page with all the reference files share: the same column, the same left
 * edge and the same side panel, so going from one to the other moves nothing but the content.
 */
export function MadeFrame({
  crumbs,
  name,
  action,
  side,
  asked,
  onClose,
  rail,
  adding,
  dropWords,
  notice,
  children,
}: MadeFrameProps) {
  const narrow = useNarrowLayout()
  const shown = !narrow && Boolean(side) && rail.open
  const folded = !narrow && Boolean(side) && !rail.open
  // The sheet keeps its words while it slides away.
  const [sheet, setSheet] = useState(side)
  useEffect(() => {
    if (asked) setSheet(side)
  }, [asked, side])
  return (
    <div className="sky-main sky-main-rail sky-made" data-rail={shown ? 'open' : 'closed'} {...adding.drop}>
      <div className="sky-doc-column">
        <header className="sky-head">
          <span className="sky-title sky-crumbs">
            <span className="sky-crumb-dirs">
              {crumbs.map((crumb) => (
                <span key={crumb.label} className={crumb.far ? 'sky-made-far' : undefined}>
                  <button type="button" className="sky-crumb" onClick={crumb.onClick}>
                    {crumb.label}
                  </button>
                  <span className="sky-crumb-sep">›</span>
                </span>
              ))}
            </span>
            <span className="sky-crumb-name">{name}</span>
          </span>
          {(action || folded) && (
            <nav className="sky-tabs">
              {action}
              {folded && <RailToggle open={false} onClick={rail.toggle} />}
            </nav>
          )}
        </header>
        <div className="sky-scroll">{children}</div>
      </div>
      {shown && (
        <aside className="sky-rail sky-made-rail" aria-label="Details">
          <div className="sky-rail-head">
            <RailToggle open onClick={rail.toggle} />
          </div>
          {side}
        </aside>
      )}
      {narrow && (
        <Drawer opened={asked} onClose={onClose} position="bottom" size="auto" title="Details">
          <div className="sky-made-sheet">{asked ? side : sheet}</div>
        </Drawer>
      )}
      <AddFiles adding={adding} dropWords={dropWords} />
      {notice && <MadeNotice key={notice.key} notice={notice} />}
    </div>
  )
}
