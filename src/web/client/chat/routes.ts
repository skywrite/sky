/**
 * Saved-chat URL parsing and builders.
 *
 * A saved chat's page lives under its day, matching meetings and messages:
 * `/<YYYY-MM-DD>/chats/<subpath>`, where `<subpath>` may include nested
 * branch folders or `_threads/` under `actions/ai-chats/`.
 */

export interface ChatRoute {
  ymd: string
  /** Relative path under `actions/ai-chats/`, without `.md` */
  slug: string
}

export function threadHref(id: string, returnTo?: string | null): string {
  return `/thread/${encodeURIComponent(id)}${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`
}

const CHAT_ROUTE_RE = /^\/(\d{4}-\d{2}-\d{2})\/chats\/(.+?)\/?$/
const CHAT_PATH_RE = /^time\/(\d{4})\/(?:[^/]+\/){1,2}(\d{2})-(\d{2})\/actions\/ai-chats\/(.+)\.md$/

/** Parse `/<YYYY-MM-DD>/chats/<subpath>`; returns null for any other path or unsafe segments. */
export function chatRouteOf(pathname: string): ChatRoute | null {
  const match = CHAT_ROUTE_RE.exec(pathname)
  if (!match) return null
  const ymd = match[1]!
  const rawSegments = match[2]!.split('/')
  const decoded: string[] = []
  for (const segment of rawSegments) {
    if (!segment) return null
    let part: string
    try {
      part = decodeURIComponent(segment)
    } catch {
      return null
    }
    if (!part || part === '.' || part === '..' || part === '_api' || part.includes('/') || part.startsWith('.')) {
      return null
    }
    decoded.push(part)
  }
  return decoded.length > 0 ? { ymd, slug: decoded.join('/') } : null
}

/** Build `/<YYYY-MM-DD>/chats/<encoded-subpath>` from a notebook-relative path; null for non-chats. */
export function chatHref(relativePath: string): string | null {
  const match = CHAT_PATH_RE.exec(relativePath)
  if (!match) return null
  const [, year, month, day, subpath] = match
  const encoded = subpath!
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `/${year}-${month}-${day}/chats/${encoded}`
}
