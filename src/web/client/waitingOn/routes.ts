export const WAITING_ON_HREF = '/waiting-on'

export interface WaitingOnRoute {
  /** The thing open over the list, or null for the list alone */
  open: string | null
}

/** `/waiting-on` is the list, and `/waiting-on/<id>` the list with one thing open, so Back closes it. */
export function waitingOnRouteOf(path: string): WaitingOnRoute | null {
  if (path !== WAITING_ON_HREF && !path.startsWith(WAITING_ON_HREF + '/')) return null
  const segment = path.slice(WAITING_ON_HREF.length + 1)
  try {
    return { open: decodeURIComponent(segment) || null }
  } catch {
    // A mangled address still opens the list.
    return { open: null }
  }
}

export function waitingHref(id: string): string {
  return `${WAITING_ON_HREF}/${encodeURIComponent(id)}`
}
