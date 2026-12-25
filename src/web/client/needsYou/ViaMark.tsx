import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { SidebarIcon, type SidebarIconName } from '../shell/sidebarIcon.tsx'

/** Sky's own pages carry the sidebar's icon for them. */
const OWN: Record<string, { icon: SidebarIconName; label: string }> = {
  agents: { icon: 'agents', label: 'Agents' },
  chat: { icon: 'chat', label: 'Chat' },
  decisions: { icon: 'future', label: 'Decisions' },
  Meeting: { icon: 'people', label: 'Meeting' },
  projects: { icon: 'projects', label: 'Projects' },
  promises: { icon: 'today', label: 'Your daily summary' },
}

/** Where something came from, in a fixed slot so every sentence starts on the same line. */
export function ViaMark({ via }: { via: string }) {
  const own = OWN[via]
  if (!own) return <ServiceLogo service={via} />
  return (
    <span className="sky-ny-own-mark" role="img" aria-label={own.label} title={own.label}>
      <SidebarIcon name={own.icon} />
    </span>
  )
}
