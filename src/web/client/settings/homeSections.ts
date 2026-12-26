import type { SettingsGroup, SettingsSection } from './settingsRoutes.ts'

/**
 * The Settings home a phone opens: every settings page once, grouped as the sidebar
 * groups them. Quiet sections are the ones the sidebar dims at its foot.
 */
export const HOME_SECTIONS: ReadonlyArray<{
  heading: SettingsGroup | 'General' | 'Integrations' | 'System' | null
  pages: readonly SettingsSection[]
  quiet?: boolean
  /** Only an agent's own Sky shows these. */
  agent?: boolean
}> = [
  { heading: 'General', pages: ['appearance'] },
  { heading: null, pages: ['updates'], agent: true },
  { heading: 'Me', pages: ['about-me', 'writing-voice', 'spelling-grammar'] },
  { heading: 'AI', pages: ['models', 'coding-harness', 'speech', 'prompts'] },
  { heading: 'Notebook', pages: ['files-folders', 'day-review', 'reminders'] },
  { heading: 'Integrations', pages: ['connections', 'payments', 'browser-automation', 'extensions'] },
  { heading: 'System', pages: ['advanced', 'experimental', 'about'], quiet: true },
]

/**
 * Where a home row goes. Appearance's own address is `/settings`, which is the home itself
 * on a phone, so its row uses the page's other address.
 */
export function homeRowHref(section: SettingsSection, href: string): string {
  return section === 'appearance' ? '/settings/appearance' : href
}
