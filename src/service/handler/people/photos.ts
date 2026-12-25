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
  const created = asString(doc.yaml['created'])
  return created && /^\d{4}-\d{2}-\d{2}/.test(created) ? created.slice(0, 10) : undefined
}

/**
 * Extract capture date + high-resolution sort key from a media filename prefix (`YYYY-MM-DD_HH-MM_...`,
 * `YYYY-MM-DD_HHMMSS_...`, or `YYYY-MM-DD_...`).
 */
function filenameTimestamp(file: string): { date: string; sortKey: string } | null {
  const base = path.posix.basename(file.replaceAll('\\', '/'))
  const hm = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})(?:[_.-]|$)/.exec(base)
  if (hm) return { date: hm[1]!, sortKey: `${hm[1]}T${hm[2]}:${hm[3]}:00` }
  const hms = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})(?:[_.-]|$)/.exec(base)
  if (hms) return { date: hms[1]!, sortKey: `${hms[1]}T${hms[2]}:${hms[3]}:${hms[4]}` }
  const day = /^(\d{4}-\d{2}-\d{2})(?:[_.-]|$)/.exec(base)
  if (day) return { date: day[1]!, sortKey: `${day[1]}T00:00:00` }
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
        const ref = rel.replace(/\.md$/i, '')
        return { placeRef: ref, placeLabel: describePlace(store.places, ref) }
      }
    }
  }
  return null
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
  const resolvedNames = new Map<string, string | null>()
  const resolveTarget = (name: string): string | null => {
    const cached = resolvedNames.get(name)
    if (cached !== undefined) return cached
    const ref = store.resolve(name)
    const target = 'path' in ref && typeof ref.path === 'string' ? toNotebookRelativePath(base, ref.path) : null
    resolvedNames.set(name, target)
    return target
  }

  const hits: Array<{ photo: ProfilePhoto; sortKey: string }> = []
  const seen = new Set<string>()

  for (const { path: docPath, doc } of documentsOf(store, base)) {
    if (docPath === personId) continue
    if (isMessageDocumentPath(docPath)) continue
    if (!allowed(path.resolve(base, docPath))) continue
    if (doc.attachments.length === 0) continue

    const docDate = documentDate(docPath, doc)
    const docTitle = documentTitle(docPath, doc)
    const docPlaceCandidates = [asString(doc.yaml['where']), asString(doc.yaml['location'])].filter((v): v is string =>
      Boolean(v),
    )

    for (const attachment of doc.attachments) {
      if (!isVisualMediaFile(attachment.file)) continue
      const rel = attachment.rel ?? []
      if (rel.length === 0) continue
      if (!rel.some((name) => resolveTarget(name) === personId)) continue

      const id = `${docPath}::${attachment.file}`
      if (seen.has(id)) continue
      seen.add(id)

      const fileTs = filenameTimestamp(attachment.file)
      const date = fileTs?.date ?? docDate
      const sortKey = fileTs?.sortKey ?? (docDate ? `${docDate}T00:00:00` : '')
      const place = resolvePlace(store, base, rel) ?? resolvePlace(store, base, docPlaceCandidates)

      hits.push({
        sortKey,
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
      })
    }
  }

  hits.sort(
    (a, b) =>
      b.sortKey.localeCompare(a.sortKey) ||
      b.photo.file.localeCompare(a.photo.file) ||
      a.photo.docPath.localeCompare(b.photo.docPath),
  )

  return hits.map((entry) => entry.photo)
}
