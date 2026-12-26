import type { JSX } from 'react'
import type { SettingsSection } from './settingsRoutes.ts'

const SECTION_SHAPES: Record<SettingsSection, JSX.Element> = {
  appearance: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5a8.5 8.5 0 0 1 0 17V3.5Z" fill="currentColor" fillOpacity="0.16" />
      <path d="M12 3.5v17" />
    </>
  ),
  updates: (
    <>
      <path d="M12 19V5m-5 5 5-5 5 5" />
      <path d="M5 19h14" />
    </>
  ),
  'about-me': (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 19.5c.9-3.6 3.5-5.5 7-5.5s6.1 1.9 7 5.5" />
    </>
  ),
  'writing-voice': (
    <>
      <path d="M15.5 4.5 19.5 8.5 9 19l-5 1 1-5 10.5-10.5Z" />
      <path d="m13 7 4 4" />
    </>
  ),
  'spelling-grammar': (
    <>
      <path d="m4 17 4.2-11h1.6L14 17M5.6 13.2h6.8" />
      <path d="m14.5 16.5 2 2 4-4.5" />
    </>
  ),
  models: <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5" />,
  'coding-harness': (
    <>
      <rect x="2.5" y="4" width="19" height="16" rx="3" />
      <path d="m6.5 9 3 3-3 3M12 15h5" />
    </>
  ),
  speech: (
    <>
      <path d="M4 10v4m4-7v10m4-12v14m4-10v6m4-4v2" />
    </>
  ),
  prompts: (
    <>
      <path d="M7 3.5h7.5L19 8v12.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20.5V5A1.5 1.5 0 0 1 6.5 3.5Z" />
      <path d="M14 3.5V8.5h5M8.5 12h7M8.5 15.5h5" />
    </>
  ),
  'files-folders': (
    <path d="M3.5 7.5V6a2 2 0 0 1 2-2h4.2l2.3 2.5h6.5a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z" />
  ),
  'day-review': (
    <>
      <path d="M3 18h18M6.5 18a5.5 5.5 0 0 1 11 0M12 5v3M5 10.5l2 2M19 10.5l-2 2" />
    </>
  ),
  reminders: (
    <>
      <path d="M6.5 16.5h11l-1.3-2.2V10a4.2 4.2 0 0 0-8.4 0v4.3l-1.3 2.2Z" />
      <path d="M10 19a2 2 0 0 0 4 0" />
    </>
  ),
  connections: (
    <>
      <path d="M9.5 14.5 14.5 9.5" />
      <path d="M11 7.5 13 5.5a3.5 3.5 0 1 1 5 5l-2 2" />
      <path d="M13 16.5 11 18.5a3.5 3.5 0 0 1-5-5l2-2" />
    </>
  ),
  payments: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2.5" />
      <path d="M3 10.2h18M15 14.2h3" />
    </>
  ),
  'browser-automation': (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.8 12h16.4M12 3.5c2.6 2.5 3.8 5.4 3.8 8.5s-1.2 6-3.8 8.5c-2.6-2.5-3.8-5.4-3.8-8.5s1.2-6 3.8-8.5Z" />
    </>
  ),
  extensions: <path d="M4.5 4.5h5.5a2.3 2.3 0 1 1 4 0h5.5V10a2.3 2.3 0 1 0 0 4v5.5H14a2.3 2.3 0 1 0-4 0H4.5Z" />,
  advanced: (
    <>
      <path d="M4 7h10m4 0h2M4 12h4m4 0h8M4 17h12m4 0h0" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="17" r="2" />
    </>
  ),
  experimental: (
    <>
      <path d="M9.5 4h5M10.5 4v5.2L5.8 17.5A1.8 1.8 0 0 0 7.4 20h9.2a1.8 1.8 0 0 0 1.6-2.5l-4.7-8.3V4" />
      <path d="M8 15h8" />
    </>
  ),
  about: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5m0-8.2v.2" />
    </>
  ),
}

export function SettingsSectionIcon({
  section,
  size = 18,
  className = 'sky-settings-icon',
}: {
  section: SettingsSection
  size?: number
  className?: string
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
      {SECTION_SHAPES[section]}
    </svg>
  )
}
