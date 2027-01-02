import type { ReactNode } from 'react'
import type { ExplorerIconName } from './folderMeta.ts'

const PATHS: Record<ExplorerIconName, ReactNode> = {
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4.5" rx="1.5" />
      <path d="M5 8.5v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-10M10 13h4" />
    </>
  ),
  automations: <path d="m13.3 2-9 11h6.8L10.7 22l9-12h-6.8L13.3 2Z" />,
  book: (
    <>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z" />
      <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
      <path d="M8 2.5v4M16 2.5v4M3 9.5h18" />
    </>
  ),
  chart: <path d="M4 19h16M7 15v-4M12 15V7M17 15v-7" />,
  chat: (
    <>
      <path d="M7 4h10a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4H9l-5 3v-5a4 4 0 0 1-1-2V8a4 4 0 0 1 4-4Z" />
      <path d="M7 9h10M7 13h6" />
    </>
  ),
  chevronRight: <path d="m9 6 6 6-6 6" />,
  collapse: <path d="M7 9l5-4 5 4M7 15l5 4 5-4" />,
  collections: <path d="m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5" />,
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5.5-5.5 2 2-5.5 5.5-2Z" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  datasets: (
    <>
      <ellipse cx="12" cy="5.5" rx="8" ry="3" />
      <path d="M4 5.5v13c0 4 16 4 16 0v-13M4 12c0 4 16 4 16 0" />
    </>
  ),
  external: <path d="M14 4h6v6M10 14 20 4M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />,
  file: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </>
  ),
  flame: (
    <path d="M12 3c2.5 3 5 5.8 5 9.5a5 5 0 1 1-10 0c0-1.8.8-3.4 1.8-4.8.4 1.3 1.4 2 2.4 2.2C10.5 7.4 11 5 12 3Z" />
  ),
  folder: <path d="M3 7V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  future: <path d="M2 18h20M6 18a6 6 0 0 1 12 0M12 5v3M4.2 10.2l2.1 2.1M19.8 10.2l-2.1 2.1" />,
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  groups: (
    <>
      <circle cx="12" cy="8" r="3" />
      <path d="M6 20v-1a6 6 0 0 1 12 0v1M6 5a3 3 0 0 0 0 6m-1 2a5 5 0 0 0-3 5m16-13a3 3 0 0 1 0 6m1 2a5 5 0 0 1 3 5" />
    </>
  ),
  library: <path d="M4 19.5v-15M8.5 19.5v-15M13 4.5l4.5 15M20 19.5v-11" />,
  list: <path d="M4 7h16M4 12h16M4 17h16" />,
  orgs: <path d="M3 21h18M5 21V4h10v17m0-12h4v12M8 8h1m2 0h1m-4 4h1m2 0h1m-4 4h1m2 0h1" />,
  people: (
    <>
      <circle cx="10" cy="7" r="3.5" />
      <path d="M3 20v-1a7 7 0 0 1 14 0v1M16.5 4.5a3.3 3.3 0 0 1 0 6M18 14a5 5 0 0 1 3 4.5V20" />
    </>
  ),
  places: (
    <>
      <path d="M19.5 9.5c0 5-7.5 12-7.5 12s-7.5-7-7.5-12a7.5 7.5 0 1 1 15 0Z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  projects: (
    <>
      <rect x="2.5" y="7" width="19" height="14" rx="2.5" />
      <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12.5a29 29 0 0 0 18 0M12 12v3" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  spark: <path d="m12 3 2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />,
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </>
  ),
  wrench: (
    <path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8L4 17a1.8 1.8 0 0 0 2.6 2.6l4.9-4.9a4.5 4.5 0 0 0 5.8-5.8l-2.6 2.6-2.6-2.6 2.6-2.6Z" />
  ),
}

export function ExplorerIcon({
  name,
  className,
  size = 18,
}: {
  name: ExplorerIconName
  className?: string
  size?: number
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}
