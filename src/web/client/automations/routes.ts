export type AutomationRoute =
  | { view: 'overview' }
  | { view: 'new'; draftId: string | null }
  | { view: 'detail'; name: string }

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/**
 * Parse `/automations`, `/automations/new`, `/automations/new/<draftId>`, and `/automations/<name>`.
 * Handles trailing slashes and malformed URI encoding without throwing, and never matches `_api` as a record.
 */
export function automationRouteOf(pathname: string): AutomationRoute | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (clean === '/automations') return { view: 'overview' }
  if (!clean.startsWith('/automations/')) return null

  const rest = clean.slice('/automations/'.length)
  if (!rest) return { view: 'overview' }
  const segments = rest.split('/')
  const first = segments[0]!
  if (first === '_api') return null

  if (first === 'new') {
    if (segments.length === 1) return { view: 'new', draftId: null }
    if (segments.length === 2) {
      const draftId = safeDecode(segments[1]!)
      if (!draftId || draftId === '_api') return null
      return { view: 'new', draftId }
    }
    return null
  }

  if (segments.length !== 1) return null
  const name = safeDecode(first)
  if (!name || name === '_api' || name.includes('/')) return null
  return { view: 'detail', name }
}

export const automationsHref = () => '/automations'

export const newAutomationHref = (draftId?: string | null) =>
  draftId ? `/automations/new/${encodeURIComponent(draftId)}` : '/automations/new'

export const automationDetailHref = (name: string) => `/automations/${encodeURIComponent(name)}`
