/**
 * Where a saved message is found in the web app, and what makes several saved
 * files one conversation. The page's view reads these
 * (service/handler/explorer/conversation.ts), and so does a command that has
 * just saved a message and opens it, without loading the service's routes.
 */

import parseTimePath from '#shared/nbfs/parseTimePath.ts'

/** The file's name without its extension: its slug under its day. */
export function messageSlug(relativePath: string): string {
  return (relativePath.split('/').pop() ?? '').replace(/\.md$/, '')
}

/** A saved conversation: a markdown file in a day's `actions/messages/`. */
export function isMessagePath(relativePath: string): boolean {
  return /(^|\/)actions\/messages\/[^/]+\.md$/.test(relativePath)
}

/**
 * The conversation's page, `/<day>/messages/<slug>`; null for a file that is
 * not a message under a day. The explorer keeps showing the file as written.
 */
export function messageHref(relativePath: string): string | null {
  if (!isMessagePath(relativePath)) return null
  const time = parseTimePath(relativePath)
  if (time?.kind !== 'day') return null
  return `/${time.date.toString()}/messages/${encodeURIComponent(messageSlug(relativePath))}`
}

/** Slack and email threads start and end, so their days read as one page; a messenger chat does not. */
export function joinsDays(medium: unknown): boolean {
  const name = typeof medium === 'string' ? medium.trim().toLowerCase() : ''
  return name.startsWith('slack') || name === 'email' || name === 'gmail'
}

/** The keys under which a file is filed with the rest of its conversation. */
export function conversationKeys(yaml: Record<string, unknown>): string[] {
  return (['follow', 'threadId', 'chat'] as const)
    .filter((key) => typeof yaml[key] === 'string' || typeof yaml[key] === 'number')
    .map((key) => `${key}:${String(yaml[key]).trim()}`)
    .filter((key) => !key.endsWith(':'))
}
