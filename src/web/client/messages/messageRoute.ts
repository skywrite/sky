export interface MessageRoute {
  ymd: string
  /** The file's name without `.md` */
  slug: string
}

/** `/2026-09-11/messages/09-00_slack_Jane_Atlas` is a conversation's page; null for any other path. */
export function messageRouteOf(pathname: string): MessageRoute | null {
  const match = /^\/(\d{4}-\d{2}-\d{2})\/messages\/([^/]+)$/.exec(pathname)
  if (!match) return null
  try {
    return { ymd: match[1]!, slug: decodeURIComponent(match[2]!) }
  } catch {
    return null
  }
}

/**
 * The page for a message file under a day, from its notebook path; null for
 * any other file, which opens in the explorer. The day folder carries its
 * own month, whichever way the weeks above it are named.
 */
export function messageHref(path: string): string | null {
  const match = /^time\/(\d{4})\/(?:[^/]+\/){1,2}(\d{2})-(\d{2})\/actions\/messages\/([^/]+)\.md$/.exec(path)
  return match ? `/${match[1]}-${match[2]}-${match[3]}/messages/${encodeURIComponent(match[4]!)}` : null
}
