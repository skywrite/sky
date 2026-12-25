/**
 * Route parsing and URL builders for `/<ymd>/moments/<slug>` and `/<ymd>/moments/new`.
 */

import { momentHref, momentHrefOf, NEW_MOMENT } from '#lib/notebook/momentPage.ts'

export { momentHref, momentHrefOf, NEW_MOMENT }

export interface MomentRoute {
  ymd: string
  /** The file's name without `.md`, or `new` for a blank moment */
  slug: string
}

/** The moment a pathname names; null for any other path or malformed encoding. */
export function momentRouteOf(pathname: string): MomentRoute | null {
  const clean = pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname
  const match = /^\/(\d{4}-\d{2}-\d{2})\/moments\/([^/]+)$/.exec(clean)
  if (!match) return null
  let slug: string
  try {
    slug = decodeURIComponent(match[2]!)
  } catch {
    return null
  }
  if (!slug || slug === '_api' || slug.includes('/') || slug.includes('\\')) return null
  return { ymd: match[1]!, slug }
}
