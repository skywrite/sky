import * as path from 'node:path'
import { isMessageDocumentPath, isVideoFile, isVisualMediaFile } from '#lib/photos/mediaTypes.ts'
import { describePlace } from '#lib/places/describe.ts'
import type Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { normalizePlaceRef } from '#shared/models/Place/mod.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { toNotebookRelativePath } from '../markdown-preview/request.ts'
import { documentsOf } from '../vocabulary/mod.ts'
import type { ProfilePhoto } from './types.ts'

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function stem(relPath: string): string {
  const name = relPath.split('/').pop() ?? relPath
  return name.replace(/\.md$/i, '')
}

function documentTitle(docPath: string, doc: Document): string {
  return asString(doc.yaml['title']) ?? asString(doc.yaml['name']) ?? asString(doc.yaml['summary']) ?? stem(docPath)
}

function documentDate(docPath: string, doc: Document): string | undefined {
  const time = parseTimePath(docPath)
  if (time) return time.start.toString()
  for (const key of ['when', 'date', 'created'] as const) {
    const val = asString(doc.yaml[key])
    if (val && /^\d{4}-\d{2}-\d{2}/.test(val)) return val.slice(0, 10)
  }
  return undefined
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return false
  const maxDay =
    month === 2
      ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
        ? 29
        : 28
      : [4, 6, 9, 11].includes(month)
        ? 30
        : 31
  return day <= maxDay
}

/**
 * Extract capture date + high-resolution sort key from a media filename prefix (`YYYY-MM-DD_HH-MM_...`,
 * `YYYY-MM-DD_HHMMSS_...`, or `YYYY-MM-DD_...`).
 */
function filenameTimestamp(file: string): { date: string; sortKey: string } | null {
  const base = path.posix.basename(file.replaceAll('\\', '/'))
  const hm = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})(?:[_.-]|$)/.exec(base)
  if (hm) {
    const [y, mo, d, h, mi] = hm.slice(1).map(Number) as [number, number, number, number, number]
    if (isValidYmd(y, mo, d) && h <= 23 && mi <= 59) {
      const date = `${hm[1]}-${hm[2]}-${hm[3]}`
      return { date, sortKey: `${date}T${hm[4]}:${hm[5]}:00` }
    }
  }
  const hms = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})(?:[_.-]|$)/.exec(base)
  if (hms) {
    const [y, mo, d, h, mi, s] = hms.slice(1).map(Number) as [number, number, number, number, number, number]
    if (isValidYmd(y, mo, d) && h <= 23 && mi <= 59 && s <= 59) {
      const date = `${hms[1]}-${hms[2]}-${hms[3]}`
      return { date, sortKey: `${date}T${hms[4]}:${hms[5]}:${hms[6]}` }
    }
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:[_.-]|$)/.exec(base)
  if (day) {
    const [y, mo, d] = day.slice(1).map(Number) as [number, number, number]
    if (isValidYmd(y, mo, d)) {
      const date = `${day[1]}-${day[2]}-${day[3]}`
      return { date, sortKey: `${date}T00:00:00` }
    }
  }
  return null
}

function resolvePlace(
  store: MarkdownStore,
  base: string,
  candidates: readonly string[],
): { placeRef: string; placeLabel: string } | null {
  for (const raw of candidates) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const normalized = normalizePlaceRef(trimmed)
    if (normalized) {
      const saved = store.places.findByPlacePath(normalized)
      const ref = saved?.placePath ?? normalized
      return { placeRef: ref, placeLabel: describePlace(store.places, ref) }
    }
    const resolved = store.resolve(trimmed)
    if ('path' in resolved && typeof resolved.path === 'string') {
      const rel = toNotebookRelativePath(base, resolved.path)
      if (rel.startsWith('places/')) {
        const ref = normalizePlaceRef(rel) ?? rel.replace(/\.md$/i, '')
        return { placeRef: ref, placeLabel: describePlace(store.places, ref) }
      }
    }
  }
  return null
}

interface IndexedProfilePhoto {
  photo: ProfilePhoto
  sortKey: string
  docAbsPath: string
}

const photoIndexCache = new WeakMap<
  MarkdownStore,
  { version: number; base: string; byPerson: Map<string, IndexedProfilePhoto[]> }
>()

function buildPhotoIndex(store: MarkdownStore, base: string): Map<string, IndexedProfilePhoto[]> {
  const cached = photoIndexCache.get(store)
  if (cached && cached.version === store.version && cached.base === base) return cached.byPerson

  const resolvedNames = new Map<string, string | null>()
  const resolveTarget = (name: string): string | null => {
    const hit = resolvedNames.get(name)
    if (hit !== undefined) return hit
    const ref = store.resolve(name)
    const target = 'path' in ref && typeof ref.path === 'string' ? toNotebookRelativePath(base, ref.path) : null
    resolvedNames.set(name, target)
    return target
  }

  const byPerson = new Map<string, IndexedProfilePhoto[]>()
  const seenByPerson = new Map<string, Set<string>>()

  for (const { path: docPath, doc } of documentsOf(store, base)) {
    if (isMessageDocumentPath(docPath)) continue
    if (doc.attachments.length === 0) continue

    const docAbsPath = path.resolve(base, docPath)
    const docDate = documentDate(docPath, doc)
    const docTitle = documentTitle(docPath, doc)
    const docPlaceCandidates = [asString(doc.yaml['where']), asString(doc.yaml['location'])].filter((v): v is string =>
      Boolean(v),
    )

    for (const attachment of doc.attachments) {
      if (!isVisualMediaFile(attachment.file)) continue
      const rel = attachment.rel ?? []
      if (rel.length === 0) continue

      const matchedPeople = new Set<string>()
      for (const name of rel) {
        const target = resolveTarget(name)
        if (target && target !== docPath) matchedPeople.add(target)
      }
      if (matchedPeople.size === 0) continue

      const id = `${docPath}::${attachment.file}`
      const fileTs = filenameTimestamp(attachment.file)
      const date = fileTs?.date ?? docDate
      const sortKey = fileTs?.sortKey ?? (docDate ? `${docDate}T00:00:00` : '')
      const place = resolvePlace(store, base, rel) ?? resolvePlace(store, base, docPlaceCandidates)

      const entry: IndexedProfilePhoto = {
        sortKey,
        docAbsPath,
        photo: {
          id,
          file: attachment.file,
          docPath,
          docTitle,
          ...(docDate ? { docDate } : {}),
          ...(date ? { date } : {}),
          kind: isVideoFile(attachment.file) ? 'video' : 'photo',
          caption: attachment.caption ?? '',
          rel: [...rel],
          ...(place ? place : {}),
        },
      }

      for (const personId of matchedPeople) {
        let seen = seenByPerson.get(personId)
        if (!seen) {
          seen = new Set()
          seenByPerson.set(personId, seen)
        }
        if (seen.has(id)) continue
        seen.add(id)
        let list = byPerson.get(personId)
        if (!list) {
          list = []
          byPerson.set(personId, list)
        }
        list.push(entry)
      }
    }
  }

  for (const list of byPerson.values()) {
    list.sort(
      (a, b) =>
        b.sortKey.localeCompare(a.sortKey) ||
        b.photo.file.localeCompare(a.photo.file) ||
        a.photo.docPath.localeCompare(b.photo.docPath),
    )
  }

  photoIndexCache.set(store, { version: store.version, base, byPerson })
  return byPerson
}

/**
 * Collect visual media (photos and videos) tagged with `personId` across notebook documents,
 * excluding pulled-in message captures and the person's own profile attachments (such as business cards).
 * Sorted newest first by capture timestamp (filename EXIF prefix, falling back to document date).
 */
export function linkedPhotosOf(
  store: MarkdownStore,
  base: string,
  personId: string,
  allowed: (absolutePath: string) => boolean,
): ProfilePhoto[] {
  const list = buildPhotoIndex(store, base).get(personId)
  if (!list || list.length === 0) return []
  return list.filter((entry) => allowed(entry.docAbsPath)).map((entry) => entry.photo)
}
