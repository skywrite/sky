/**
 * URL routing for Slide Themes inside Sky Made:
 * - `/made/themes` — all built-in and custom themes
 * - `/made/themes/<slug>` — selected theme open in the Details rail
 */
export const THEMES_PAGE = '/made/themes'

export function isThemesPath(pathname: string): boolean {
  return pathname === THEMES_PAGE || pathname.startsWith(`${THEMES_PAGE}/`)
}

export function themeSlugOf(pathname: string): string | null {
  if (!pathname.startsWith(`${THEMES_PAGE}/`)) return null
  const rest = pathname.slice(THEMES_PAGE.length).replace(/^\/+|\/+$/g, '')
  if (!rest) return null
  const first = rest.split('/')[0]
  if (!first || first === '_api') return null
  try {
    return decodeURIComponent(first)
  } catch {
    return null
  }
}

export function themeHref(slug?: string | null): string {
  return slug ? `${THEMES_PAGE}/${encodeURIComponent(slug)}` : THEMES_PAGE
}
