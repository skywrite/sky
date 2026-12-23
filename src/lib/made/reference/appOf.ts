import { parseGoogleUrl } from '#lib/google/parseGoogleUrl.ts'

const APPS = { slides: 'Google Slides', doc: 'Google Docs', sheet: 'Google Sheets' } as const

/** The app a thing kept outside this Mac lives in, and what a person calls the thing. */
export function appOf(url: string): { app: string; word: string } {
  const ref = parseGoogleUrl(url)
  const app = ref?.kind && ref.kind !== 'folder' ? APPS[ref.kind] : undefined
  if (app) return { app, word: app }
  if (ref) return { app: 'Google Drive', word: 'Google file' }
  const host = URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : url
  return /(^|\.)notion\.(so|site)$/.test(host)
    ? { app: 'Notion', word: 'Notion page' }
    : { app: host, word: 'Web page' }
}
