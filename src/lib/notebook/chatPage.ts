/**
 * Where a saved chat is found in the web app (`/<YYYY-MM-DD>/chats/<subpath>`).
 * Shared by the service's saved-chat routes and CLI helpers without loading
 * HTTP handlers.
 */

const CHAT_PATH_RE = /^time\/(\d{4})\/(?:[^/]+\/){1,2}(\d{2})-(\d{2})\/actions\/ai-chats\/(.+)\.md$/

/**
 * The dedicated Chat view URL for a saved chat file under a day, supporting
 * nested branches and `_threads/`. Returns null for any other notebook path.
 */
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
