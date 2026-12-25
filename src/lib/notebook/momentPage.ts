/**
 * A moment's page lives under its day, the way a note's or meeting's does:
 * `/2026-06-14/moments/Kite-Afternoon`, the file's name without `.md`.
 */

export const NEW_MOMENT = 'new'

export function momentHref(ymd: string, slug: string): string {
  return `/${ymd}/moments/${encodeURIComponent(slug)}`
}

/**
 * The page for a moment filed under a day, from its notebook-relative path;
 * null for any other file.
 */
export function momentHrefOf(filePath: string): string | null {
  const normalized = filePath.replaceAll('\\', '/')
  const match = /^time\/(\d{4})\/(?:[^/]+\/){1,2}(\d{2})-(\d{2})\/actions\/moments\/([^/]+)\.md$/.exec(normalized)
  return match ? momentHref(`${match[1]}-${match[2]}-${match[3]}`, match[4]!) : null
}
