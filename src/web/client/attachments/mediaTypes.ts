/** Client-side helpers for visual document attachments under Files and the MediaViewer. */

import { mediaRevision } from './mediaRevision.ts'

/** How a media file relates to its document: dragged into `attachments:`, embedded inline-only, or pulled in from a message archive. */
export type AttachmentOrigin = 'attached' | 'inline' | 'message'

/** True for saved Slack/Email/Signal/iMessage captures under `actions/messages/*.md`. */
export function isMessageDocumentPath(docPath: string | undefined): boolean {
  return Boolean(docPath && /(^|\/)actions\/messages\/[^/]+\.md$/.test(docPath))
}

/** Converts a `/docs/_api/file/...` URL into its matching `/docs/_api/media/<kind>/...` URL. */
export function mediaRouteFromFileHref(kind: 'meta' | 'reveal', fileHref: string): string | null {
  const prefix = '/docs/_api/file/'
  if (!fileHref.startsWith(prefix)) return null
  return `/docs/_api/media/${kind}/${fileHref.slice(prefix.length)}`
}

const PHOTO_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.bmp',
  '.heic',
  '.heif',
  '.tif',
  '.tiff',
])
const CONVERTED_PHOTO_EXTENSIONS = new Set(['.heic', '.heif', '.tif', '.tiff'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv'])

function extOf(name: string): string {
  const clean = name.split(/[?#]/)[0] ?? ''
  const dot = clean.lastIndexOf('.')
  return dot >= 0 ? clean.slice(dot).toLowerCase() : ''
}

export function isPhotoName(name: string): boolean {
  return PHOTO_EXTENSIONS.has(extOf(name))
}

export function isVideoName(name: string): boolean {
  return VIDEO_EXTENSIONS.has(extOf(name))
}

export function isVisualMediaName(name: string): boolean {
  return isPhotoName(name) || isVideoName(name)
}

export function needsPreviewConversion(name: string): boolean {
  return CONVERTED_PHOTO_EXTENSIONS.has(extOf(name))
}

function encodedMediaRoute(prefix: string, docPath: string, attachmentName: string, extraQuery?: string): string {
  const dir = docPath.split('/').slice(0, -1)
  const segments = [...dir, ...attachmentName.split('/')]
    .filter((s) => s.length > 0)
    .map(encodeURIComponent)
    .join('/')
  const params = new URLSearchParams()
  if (docPath) params.set('document', docPath)
  if (extraQuery) {
    for (const [k, v] of new URLSearchParams(extraQuery)) params.set(k, v)
  }
  const qs = params.toString()
  return `${prefix}/${segments}${qs ? `?${qs}` : ''}`
}

/** `v=<n>` once the photo has been edited in place during this visit, so the browser fetches the new picture. */
function revisionQuery(docPath: string, attachmentName: string): string {
  const revision = mediaRevision(docPath, attachmentName)
  return revision ? `v=${revision}` : ''
}

export function attachmentFileHref(docPath: string, attachmentName: string): string {
  const dir = docPath.split('/').slice(0, -1)
  const segments = [...dir, ...attachmentName.split('/')]
    .filter((s) => s.length > 0)
    .map(encodeURIComponent)
    .join('/')
  const query = [
    docPath && attachmentName.includes('/') ? `document=${encodeURIComponent(docPath)}` : '',
    revisionQuery(docPath, attachmentName),
  ].filter((part) => part.length > 0)
  return `/docs/_api/file/${segments}${query.length > 0 ? `?${query.join('&')}` : ''}`
}

export function attachmentThumbHref(docPath: string, attachmentName: string, width = 480): string {
  const query = [`w=${width}`, revisionQuery(docPath, attachmentName)].filter((part) => part.length > 0)
  return encodedMediaRoute('/docs/_api/media/thumb', docPath, attachmentName, query.join('&'))
}

export function attachmentDisplayHref(docPath: string, attachmentName: string): string {
  // A HEIC or TIFF is shown as a full-size JPEG made from it; `0` asks for that, with the photo's revision.
  if (needsPreviewConversion(attachmentName)) return attachmentThumbHref(docPath, attachmentName, 0)
  return attachmentFileHref(docPath, attachmentName)
}

export function attachmentMetaHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/meta', docPath, attachmentName)
}

export function attachmentRevealHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/reveal', docPath, attachmentName)
}

export function attachmentDescribeHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/describe', docPath, attachmentName)
}

export function attachmentFaceAnalyzeHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/faces/analyze', docPath, attachmentName)
}

export function attachmentRenameHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/rename', docPath, attachmentName)
}

export function attachmentLocationHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/location', docPath, attachmentName)
}

export function attachmentEditHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/edit', docPath, attachmentName)
}

/** The list of a photo's versions. */
export function attachmentHistoryHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/history', docPath, attachmentName)
}

/** One stored version of a photo: a thumbnail at `width`, or the stored file itself without one. */
export function attachmentVersionHref(
  docPath: string,
  attachmentName: string,
  version: string,
  width?: number,
): string {
  const query = `version=${encodeURIComponent(version)}${width ? `&w=${width}` : ''}`
  return encodedMediaRoute('/docs/_api/media/history-file', docPath, attachmentName, query)
}

export function attachmentRestoreHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/history-restore', docPath, attachmentName)
}

export function attachmentHistoryRevealHref(docPath: string, attachmentName: string): string {
  return encodedMediaRoute('/docs/_api/media/history-reveal', docPath, attachmentName)
}

const CLIENT_NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'phd', 'md', 'esq'])

function parseClientPerson(name: string): { key: string; first: string; surname: string } | null {
  const trimmed = name.trim()
  const hadPeoplePrefix = /^people\//i.test(trimmed)
  const stripped = trimmed
    .replace(/^people\//i, '')
    .replace(/\.md$/i, '')
    .trim()
  if (!stripped || stripped.includes('/')) return null
  const words = (hadPeoplePrefix ? stripped.replaceAll('-', ' ') : stripped)
    .replaceAll('_', ' ')
    .replaceAll(',', ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return null
  const first = words[0]!.replace(/[^A-Za-z0-9-]+/g, '')
  if (!/[A-Za-z]/.test(first)) return null
  const trailing = words.slice(1).filter((w) => !CLIENT_NAME_SUFFIXES.has(w.replace(/\./g, '').toLowerCase()))
  const lastRaw = trailing.at(-1) ?? ''
  const surname = lastRaw.replace(/[^A-Za-z0-9-]+/g, '')
  const key = [words[0]!, ...trailing].join(' ').toLowerCase()
  return { key, first, surname: /[A-Za-z]/.test(surname) ? surname : '' }
}

function isGenericStem(stem: string): boolean {
  return (
    /^(?:img|dsc|dscf|dscn|pxl|mvimg|vid|mov|mvi|dji|gopr|gx\d{2}|gh\d{2}|sam|p)[_-]?\d{3,}(?:[_-]\d+)*(?:[_-](?:mp|cover|hdr|edit|raw))?$/i.test(
      stem,
    ) ||
    /^(?:photo|image|picture|pic|video|movie|capture|clipboard|pasted(?:[-_ ]image)?)(?:[-_ ]?\d+)?$/i.test(stem) ||
    /^screen[-_ ]?(?:shot|recording)/i.test(stem) ||
    /^clean[-_ ]?shot/i.test(stem) ||
    /^\d{8}[_-]\d{6}(?:[_-]\d+)?$/.test(stem) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stem)
  )
}

function clientGroupSegment(people: readonly { key: string; first: string; surname: string }[]): string {
  const bySurname = new Map<string, { display: string; count: number; firstIndex: number }>()
  for (let i = 0; i < people.length; i++) {
    const s = people[i]!.surname
    if (!s) continue
    const k = s.toLowerCase()
    const hit = bySurname.get(k)
    if (hit) hit.count++
    else bySurname.set(k, { display: s, count: 1, firstIndex: i })
  }
  const families = [...bySurname.values()]
    .filter((f) => f.count >= 2)
    .toSorted((a, b) => b.count - a.count || a.firstIndex - b.firstIndex)
  const top = families[0]
  if (top && top.count >= 3 && top.count >= Math.ceil(people.length * 0.75) && people.length - top.count <= 1) {
    return `${top.display}-family`
  }
  if (families.length >= 2) {
    const second = families[1]!
    const covered = top!.count + second.count
    if (covered >= Math.ceil(people.length * 0.8) && people.length - covered <= 1) {
      const [first, next] = top!.firstIndex <= second.firstIndex ? [top!, second] : [second, top!]
      return `${first.display}-and-${next.display}-families`
    }
  }
  return 'Group'
}

/** Suggest a clean person- or group-aware filename preview for the MediaViewer rename action, or null if already named. */
export function suggestPersonFilename(
  currentFilename: string,
  people: readonly string[],
  datePrefix?: string,
): string | null {
  const distinct: Array<{ key: string; first: string; surname: string }> = []
  const seen = new Set<string>()
  for (const entry of people) {
    const parsed = parseClientPerson(entry)
    if (!parsed || seen.has(parsed.key)) continue
    seen.add(parsed.key)
    distinct.push(parsed)
  }
  if (distinct.length === 0) return null

  const slash = currentFilename.lastIndexOf('/')
  const base = slash >= 0 ? currentFilename.slice(slash + 1) : currentFilename
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = base.slice(dot)
  const stem = base.slice(0, dot)

  const dateMatch = /^(\d{4}-\d{2}-\d{2}(?:_\d{2}-\d{2}|_\d{6})?)_(.+)$/.exec(stem)
  const validPropPrefix = datePrefix && /^\d{4}-\d{2}-\d{2}(?:_\d{2}-\d{2})?$/.test(datePrefix) ? datePrefix : ''
  const hasExifPropPrefix = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}$/.test(validPropPrefix)
  const datePart = hasExifPropPrefix ? validPropPrefix : dateMatch ? dateMatch[1]! : validPropPrefix
  const rest = dateMatch ? dateMatch[2]! : stem

  if (distinct.length >= 4) {
    const groupSeg = clientGroupSegment(distinct)
    const lowerRest = rest.toLowerCase()
    const lowerGroup = groupSeg.toLowerCase()
    if (lowerRest === lowerGroup || lowerRest.startsWith(`${lowerGroup}-`) || lowerRest.startsWith(`${lowerGroup}_`)) {
      return null
    }
    const scenePart = isGenericStem(stem) || isGenericStem(rest) ? '' : rest
    const nextBase = `${[datePart, groupSeg, scenePart].filter(Boolean).join('_')}${ext}`
    return nextBase === base ? null : nextBase
  }

  const firstCounts = new Map<string, number>()
  for (const p of distinct) {
    const k = p.first.toLowerCase()
    firstCounts.set(k, (firstCounts.get(k) ?? 0) + 1)
  }
  const labels = distinct.map((p) =>
    (firstCounts.get(p.first.toLowerCase()) ?? 0) > 1 && p.surname
      ? `${p.first}-${p.surname[0]!.toUpperCase()}`
      : p.first,
  )
  const peopleSeg =
    labels.length === 1 ? labels[0]! : labels.length === 2 ? `${labels[0]}-and-${labels[1]}` : labels.join('-')

  const tokens = new Set(
    rest
      .toLowerCase()
      .split(/[-_\s]+/)
      .filter(Boolean),
  )
  if (labels.every((n) => n.split('-').every((part) => tokens.has(part.toLowerCase())))) return null

  const scenePart = isGenericStem(stem) || isGenericStem(rest) ? '' : rest
  const nextBase = `${[datePart, peopleSeg, scenePart].filter(Boolean).join('_')}${ext}`
  return nextBase === base ? null : nextBase
}

export function formatDuration(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}
