import { ActionIcon, Tooltip } from '@mantine/core'
import type { MouseEvent } from 'react'
import { inPlace } from './inPlace.ts'
import type { MoreLink } from './moreDestinations.ts'
import { SidebarIcon } from './sidebarIcon.tsx'

export function SidebarUtilities({
  shortcuts,
  active,
  moreOpen,
  onMore,
  navigate,
}: {
  shortcuts: MoreLink[]
  active: string | null
  moreOpen: boolean
  onMore: (event: MouseEvent<HTMLButtonElement>) => void
  navigate: (to: string) => void
}) {
  const moreCurrent = active !== null && !shortcuts.some((link) => link.href === active)
  return (
    <div className="sky-side-utilities" role="group" aria-label="Sidebar shortcuts">
      {shortcuts.map(({ href, label, icon }) => (
        <Tooltip
          key={href}
          label={label}
          position="top"
          withArrow
          openDelay={200}
          events={{ hover: true, focus: true, touch: false }}
        >
          <ActionIcon
            component="a"
            href={href}
            className="sky-side-utility"
            variant={active === href ? 'light' : 'secondary'}
            radius="md"
            aria-label={label}
            aria-current={active === href ? 'page' : undefined}
            data-active={active === href}
            onClick={(event: MouseEvent<HTMLAnchorElement>) => inPlace(event, () => navigate(href))}
          >
            <SidebarIcon name={icon} />
          </ActionIcon>
        </Tooltip>
      ))}
      <Tooltip
        label="More"
        position="top"
        withArrow
        openDelay={200}
        disabled={moreOpen}
        events={{ hover: true, focus: true, touch: false }}
      >
        <ActionIcon
          className="sky-side-utility"
          variant={moreOpen || moreCurrent ? 'light' : 'secondary'}
          radius="md"
          aria-label="More"
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          aria-controls="sky-more-panel"
          aria-current={moreCurrent ? 'true' : undefined}
          data-active={moreOpen || moreCurrent}
          onClick={onMore}
        >
          <SidebarIcon name="more" />
        </ActionIcon>
      </Tooltip>
    </div>
  )
}
