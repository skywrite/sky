import { useLocalStorage } from '@mantine/hooks'
import type { MoreLink } from './moreDestinations.ts'

const defaults = ['/whiteboard', '/automations', '/explorer']

export function useSidebarShortcuts(available: MoreLink[]) {
  const [saved, save] = useLocalStorage<string[]>({
    key: 'sky-sidebar-shortcuts',
    defaultValue: defaults,
    getInitialValueInEffect: false,
  })
  // A removed extension or a disabled experiment gives its spot back to a default shortcut.
  const hrefs = new Set([...(Array.isArray(saved) ? saved : []), ...defaults])
  const shortcuts = [...hrefs]
    .map((href) => available.find((link) => link.href === href))
    .filter((link) => link !== undefined)
    .slice(0, defaults.length)
  return { shortcuts, save }
}
