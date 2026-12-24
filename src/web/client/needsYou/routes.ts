export const NEEDS_YOU_HREF = '/needs-you'

export interface NeedsYouRoute {
  /** The thing open over the list, or null for the list alone */
  open: string | null
}

/** `/needs-you` is the list, and `/needs-you/<id>` the list with one thing open, so Back closes it. */
export function needsYouRouteOf(path: string): NeedsYouRoute | null {
  if (path !== NEEDS_YOU_HREF && !path.startsWith(NEEDS_YOU_HREF + '/')) return null
  const segment = path.slice(NEEDS_YOU_HREF.length + 1)
  try {
    return { open: decodeURIComponent(segment) || null }
  } catch {
    // A mangled address still opens the list.
    return { open: null }
  }
}

export function needHref(id: string): string {
  return `${NEEDS_YOU_HREF}/${encodeURIComponent(id)}`
}
