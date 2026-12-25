import * as path from 'node:path'
import { VIDEO_CONTENT_TYPES } from '#lib/media/video.ts'
import { isMessagePath } from '#lib/notebook/messagePage.ts'
import slugify from '#lib/string/slugify.ts'
import { combineGroupSegmentWithScene, type PhotoGroupInfo, resolvePeopleFilenameGrouping } from './peopleGrouping.ts'

/** How a media file relates to its document: dragged into `attachments:`, embedded inline-only, or pulled in from a message archive. */
export type AttachmentOrigin = 'attached' | 'inline' | 'message'

export function isMessageDocumentPath(docPath: string | undefined): boolean {
  return Boolean(docPath && isMessagePath(docPath))
}

/** Raster image extensions supported directly by modern browsers. */
export const NATIVE_PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp'])

/** Image extensions that require server-side JPEG conversion for non-Safari browsers. */
export const CONVERTED_PHOTO_EXTENSIONS = new Set(['.heic', '.heif', '.tif', '.tiff'])

export const VIDEO_EXTENSIONS = new Set(Object.keys(VIDEO_CONTENT_TYPES))

function extOf(file: string): string {
  const clean = /^https?:\/\//i.test(file) ? (file.split(/[?#]/)[0] ?? '') : file
  return path.posix.extname(clean).toLowerCase()
}

export function isPhotoFile(file: string): boolean {
  const ext = extOf(file)
  return NATIVE_PHOTO_EXTENSIONS.has(ext) || CONVERTED_PHOTO_EXTENSIONS.has(ext)
}

export function isVideoFile(file: string): boolean {
  return VIDEO_EXTENSIONS.has(extOf(file))
}

export function isVisualMediaFile(file: string): boolean {
  return isPhotoFile(file) || isVideoFile(file)
}

export function needsImageConversion(file: string): boolean {
  return CONVERTED_PHOTO_EXTENSIONS.has(extOf(file))
}

/**
 * Conservative, stem-only patterns for camera, phone, and screenshot defaults.
 * Any human-appended word (for example `IMG_0042-frame-repair.jpg` or `Kite.jpg`) is preserved.
 */
const DEVICE_DEFAULT_STEMS: readonly RegExp[] = [
  /^(?:img|dsc|dscf|dscn|pxl|mvimg|vid|mov|mvi|dji|gopr|gx\d{2}|gh\d{2}|sam|p)[_-]?\d{3,}(?:[_-]\d+)*(?:[_-](?:mp|cover|hdr|edit|raw))?$/i,
  /^(?:photo|image|picture|pic|video|movie|capture|clipboard|pasted(?:[-_ ]image)?)(?:[-_ ]?\d+)?$/i,
  /^screenshot(?:[-_ ]\d{4}[-_.]\d{2}[-_.]\d{2}(?:[-_ ](?:at[-_ ])?\d{1,2}[-_.:]\d{2}(?:[-_.:]\d{2})?(?:[-_ ]?(?:am|pm))?)?)?(?:[-_ ]?\(\d+\))?$/i,
  /^screen[-_ ]shot[-_ ]\d{4}[-_.]\d{2}[-_.]\d{2}(?:[-_ ](?:at[-_ ])?\d{1,2}[-_.:]\d{2}(?:[-_.:]\d{2})?(?:[-_ ]?(?:am|pm))?)?$/i,
  /^screen[-_ ]recording[-_ ]\d{4}[-_.]\d{2}[-_.]\d{2}(?:[-_ ](?:at[-_ ])?\d{1,2}[-_.:]\d{2}(?:[-_.:]\d{2})?(?:[-_ ]?(?:am|pm))?)?(?:[-_ ]?\(\d+\))?$/i,
  /^clean[-_ ]?shot[-_ ]\d{4}[-_.]\d{2}[-_.]\d{2}(?:[-_ ]at[-_ ]\d{2}[-_.:]\d{2}[-_.:]\d{2})?(?:@\dx)?$/i,
  /^\d{8}[_-]\d{6}(?:[_-]\d+)?$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
]

/** Matches a valid photo/video filename date prefix: definitive EXIF/QuickTime `YYYY-MM-DD_HH-MM` or fallback `YYYY-MM-DD`. */
export const PHOTO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}(?:_\d{2}-\d{2})?$/

const LEADING_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2}(?:_\d{2}-\d{2}|_\d{6})?)_(.+)$/

/** True only when the basename stem (ignoring an optional leading date/time prefix) clearly matches a device or software default. */
export function isDeviceDefaultFilename(filename: string): boolean {
  const base = path.posix.basename(filename.replaceAll('\\', '/')).trim()
  const ext = path.posix.extname(base)
  if (!ext || !isVisualMediaFile(base)) return false
  // Normalize macOS narrow no-break space (U+202F) and NBSP (U+00A0) used in Ventura+ Screenshots/Screen Recordings.
  const stem = base
    .slice(0, -ext.length)
    .replace(/[\u00a0\u202f]/g, ' ')
    .trim()
  if (!stem) return false
  const withoutDate = splitDatePrefix(stem).rest
  return DEVICE_DEFAULT_STEMS.some((pattern) => pattern.test(stem) || pattern.test(withoutDate))
}

/**
 * Apply a definitive EXIF/QuickTime `YYYY-MM-DD_HH-MM` (or `YYYY-MM-DD`) prefix to a photo or video filename,
 * replacing any existing leading date/time prefix while preserving folder, rest of stem, and extension.
 */
export function applyPhotoDatePrefix(filename: string, definitivePrefix: string): string {
  if (!PHOTO_DATE_PREFIX_RE.test(definitivePrefix)) return filename
  const normalized = filename.replaceAll('\\', '/')
  const dir = path.posix.dirname(normalized)
  const base = path.posix.basename(normalized)
  const ext = path.posix.extname(base)
  if (!ext || !isVisualMediaFile(base)) return filename
  const stem = base.slice(0, -ext.length)
  const { rest } = splitDatePrefix(stem)
  const nextBase = `${definitivePrefix}_${rest}${ext}`
  if (nextBase === base) return filename
  return dir && dir !== '.' ? `${dir}/${nextBase}` : nextBase
}

const MAX_STEM_BYTES = 160

/**
 * Validate a model-proposed scene summary and build a clean `YYYY-MM-DD_HH-MM_<Summary><ext>`
 * (or `YYYY-MM-DD_<Summary><ext>`) filename, preserving source extension casing and reserving
 * room for collision suffixes.
 * Returns `null` when the summary is empty, multi-line, path-like, or implausible.
 */
export function buildPhotoFilename(
  datePrefix: string | undefined,
  summary: string,
  originalFilename: string,
): string | null {
  const trimmed = summary.trim()
  if (!trimmed || /[\r\n/\\:?*<>|"]/.test(trimmed)) return null
  const ext = path.posix.extname(path.posix.basename(originalFilename.replaceAll('\\', '/')))
  if (!ext || !isVisualMediaFile(`a${ext}`)) return null

  const slug = slugify(trimmed, { preserveCase: true })
  const words = slug.split('-').filter(Boolean)
  if (words.length < 2 || words.length > 10) return null

  const cleanDate = datePrefix && PHOTO_DATE_PREFIX_RE.test(datePrefix) ? `${datePrefix}_` : ''
  const selected: string[] = []
  for (const word of words) {
    const candidate = `${cleanDate}${[...selected, word].join('-')}`
    if (Buffer.byteLength(candidate, 'utf8') > MAX_STEM_BYTES) break
    selected.push(word)
  }
  if (selected.length < 2) return null
  return `${cleanDate}${selected.join('-')}${ext}`
}

/** Extract a clean first name from a People display name or `people/.../First-Last` ref. */
export function firstNameOf(name: string): string {
  const trimmed = name.trim().replaceAll('\\', '/')
  const hadPeoplePrefix = /^people\//i.test(trimmed)
  let stripped = trimmed.replace(/^people\//i, '').replace(/\.md$/i, '')
  if (hadPeoplePrefix) {
    const parts = stripped.split('/').filter(Boolean)
    if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return ''
    stripped = parts.at(-1)!
  } else if (stripped.includes('/')) {
    // Skip non-person notebook paths such as `projects/...`, `places/...`, `orgs/...`, `groups/...`, `time/...`.
    return ''
  }
  const token = (hadPeoplePrefix ? stripped.split(/[\s,_-]+/)[0] : stripped.split(/[\s,_]+/)[0]) ?? ''
  const clean = slugify(token, { preserveCase: true })
  if (!clean || !/[A-Za-z]/.test(clean)) return ''
  return clean
}

/** Format up to three unique first names into a filename segment (`Jane`, `Jane-and-Maya`, `Jane-Maya-Alex`). */
export function formatPeopleNameSegment(people: readonly string[]): string {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const person of people) {
    const first = firstNameOf(person)
    if (!first) continue
    const key = first.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(first)
    if (unique.length >= 3) break
  }
  if (unique.length === 0) return ''
  if (unique.length === 1) return unique[0]!
  if (unique.length === 2) return `${unique[0]}-and-${unique[1]}`
  return unique.join('-')
}

function splitDatePrefix(stem: string): { date: string; rest: string } {
  const match = LEADING_DATE_PREFIX_RE.exec(stem)
  if (match) return { date: match[1]!, rest: match[2]! }
  return { date: '', rest: stem }
}

function stripLeadingPeopleSegment(
  rest: string,
  previousPeople?: readonly string[],
  groups?: readonly PhotoGroupInfo[],
): string {
  if (!previousPeople || previousPeople.length === 0) return rest
  const prevGrouping = resolvePeopleFilenameGrouping(previousPeople, { groups })
  const candidates = new Set<string>()
  if (prevGrouping) candidates.add(prevGrouping.segment)
  const legacySegment = formatPeopleNameSegment(previousPeople)
  if (legacySegment) candidates.add(legacySegment)
  if (prevGrouping?.kind === 'individuals' && prevGrouping.names.length === 3) {
    // Also strip natural 3-name phrasing like `Jane-Maya-and-Alex-...` when transitioning to a 4+ group.
    candidates.add(`${prevGrouping.names[0]}-${prevGrouping.names[1]}-and-${prevGrouping.names[2]}`)
  }

  const lowerRest = rest.toLowerCase()
  for (const prevSegment of candidates) {
    const lowerPrev = prevSegment.toLowerCase()
    if (lowerRest === lowerPrev) return ''
    if (lowerRest.startsWith(`${lowerPrev}_`) || lowerRest.startsWith(`${lowerPrev}-`)) {
      return rest.slice(prevSegment.length + 1)
    }
  }
  return rest
}

/**
 * Build a clean `YYYY-MM-DD_HH-MM_<PeopleOrGroup>_<Scene><ext>` (or `YYYY-MM-DD_...`) filename.
 * - 1–3 distinct people: individual first names (woven naturally into `sceneSummary` when present).
 * - 4+ distinct people: smart group/family collapse (Sky Group -> 1–2 shared surnames -> `Group`).
 * When `definitiveDatePrefix` (for example from EXIF `DateTimeOriginal`) is provided, it overrides any existing
 * date prefix in the filename; otherwise existing date/time prefixes and non-default scene stems are preserved.
 * Returns `null` when no valid improvement can be produced or (unless `allowUnchanged` is true) the name would not change.
 */
export function buildPersonAwarePhotoFilename(input: {
  datePrefix?: string
  /** Definitive EXIF `YYYY-MM-DD_HH-MM` prefix that supersedes any existing date prefix in the filename. */
  definitiveDatePrefix?: string
  people: readonly string[]
  previousPeople?: readonly string[]
  /** Optional Sky Group metadata for matching 4+ tagged people to a named group. */
  groups?: readonly PhotoGroupInfo[]
  sceneSummary?: string
  currentFilename: string
  /** Return the computed filename even when it already matches `currentFilename` (used by explicit Suggest name). */
  allowUnchanged?: boolean
}): string | null {
  const grouping = resolvePeopleFilenameGrouping(input.people, { groups: input.groups })
  if (!grouping) return null

  const normalized = input.currentFilename.replaceAll('\\', '/')
  const dir = path.posix.dirname(normalized)
  const base = path.posix.basename(normalized)
  const ext = path.posix.extname(base)
  if (!ext || !isVisualMediaFile(base)) return null
  const stem = base.slice(0, -ext.length)

  const { date: existingDate, rest: existingRest } = splitDatePrefix(stem)
  const definitive =
    input.definitiveDatePrefix && PHOTO_DATE_PREFIX_RE.test(input.definitiveDatePrefix)
      ? input.definitiveDatePrefix
      : ''
  const fallbackDate = input.datePrefix && PHOTO_DATE_PREFIX_RE.test(input.datePrefix) ? input.datePrefix : ''
  const datePart = definitive || existingDate || fallbackDate

  const finish = (rawStem: string): string | null => {
    let nextStem = rawStem
    while (Buffer.byteLength(nextStem, 'utf8') > MAX_STEM_BYTES && nextStem.includes('-')) {
      nextStem = nextStem.slice(0, nextStem.lastIndexOf('-'))
    }
    if (!nextStem || Buffer.byteLength(nextStem, 'utf8') > MAX_STEM_BYTES) return null
    const nextBase = `${nextStem}${ext}`
    if (!input.allowUnchanged && nextBase === base) return null
    return dir && dir !== '.' ? `${dir}/${nextBase}` : nextBase
  }

  // Group mode (4+ tagged people): combine the locally derived group/family label with the scene.
  if (grouping.kind === 'group') {
    const groupSeg = grouping.segment
    if (input.sceneSummary && input.sceneSummary.trim() && !/[\r\n/\\:?*<>|"]/.test(input.sceneSummary)) {
      const slug = slugify(input.sceneSummary.trim(), { preserveCase: true })
      const words = slug.split('-').filter(Boolean)
      if (words.length >= 2 && words.length <= 12) {
        const combined = combineGroupSegmentWithScene(groupSeg, words.join('-'))
        return finish([datePart, combined].filter(Boolean).join('_'))
      }
    }
    if (!isDeviceDefaultFilename(base)) {
      const lowerRest = existingRest.toLowerCase()
      const lowerGroup = groupSeg.toLowerCase()
      if (
        lowerRest === lowerGroup ||
        lowerRest.startsWith(`${lowerGroup}-`) ||
        lowerRest.startsWith(`${lowerGroup}_`)
      ) {
        return finish([datePart, existingRest].filter(Boolean).join('_'))
      }
      const stripped = stripLeadingPeopleSegment(existingRest, input.previousPeople, input.groups)
      const scenePart = stripped && !isDeviceDefaultFilename(`${stripped}${ext}`) ? stripped : ''
      const combined = scenePart ? combineGroupSegmentWithScene(groupSeg, scenePart) : groupSeg
      return finish([datePart, combined].filter(Boolean).join('_'))
    }
    return finish([datePart, groupSeg].filter(Boolean).join('_'))
  }

  // Individual mode (1–3 tagged people).
  const peopleSeg = grouping.segment
  const firstNames = grouping.names
  let scenePart = ''

  if (input.sceneSummary && input.sceneSummary.trim() && !/[\r\n/\\:?*<>|"]/.test(input.sceneSummary)) {
    const slug = slugify(input.sceneSummary.trim(), { preserveCase: true })
    const words = slug.split('-').filter(Boolean)
    if (words.length >= 2 && words.length <= 10) {
      scenePart = words.join('-')
      const sceneTokens = new Set(words.map((w) => w.toLowerCase()))
      // If the model already wove all first names naturally into the scene phrase
      // (e.g. "Jane at the park"), use that cohesive phrase directly without duplicating `Jane_`.
      if (
        firstNames.length > 0 &&
        firstNames.every((n) => n.split('-').every((part) => sceneTokens.has(part.toLowerCase())))
      ) {
        return finish([datePart, scenePart].filter(Boolean).join('_'))
      }
    }
  } else if (!isDeviceDefaultFilename(base)) {
    const candidate = stripLeadingPeopleSegment(existingRest, input.previousPeople, input.groups)
    scenePart = candidate && !isDeviceDefaultFilename(`${candidate}${ext}`) ? candidate : ''
    // Also avoid duplicating if the existing stem already equals or begins with the exact same people segment.
    const lowerScene = scenePart.toLowerCase()
    const lowerPeople = peopleSeg.toLowerCase()
    if (lowerScene === lowerPeople) scenePart = ''
    else if (lowerScene.startsWith(`${lowerPeople}_`)) scenePart = scenePart.slice(peopleSeg.length + 1)
    // Avoid duplicating when all first names already appear as whole tokens inside the scene text.
    const tokens = new Set(
      scenePart
        .toLowerCase()
        .split(/[-_\s]+/)
        .filter(Boolean),
    )
    if (firstNames.length > 0 && firstNames.every((n) => n.split('-').every((p) => tokens.has(p.toLowerCase())))) {
      return finish([datePart, scenePart].filter(Boolean).join('_'))
    }
  }

  const parts = [datePart, peopleSeg, scenePart].filter(Boolean)
  return finish(parts.join('_'))
}

/**
 * Validate a user-entered rename for an attachment, preserving its folder and file extension.
 * Returns the normalized notebook-relative attachment path, or `null` when invalid.
 */
export function sanitizeAttachmentRename(proposed: string, currentFilename: string): string | null {
  const trimmed = proposed.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return null
  if (/[/\\:\u0000-\u001f\u007f*?<>|"]/.test(trimmed)) return null

  const normalized = currentFilename.replaceAll('\\', '/')
  const dir = path.posix.dirname(normalized)
  const currentBase = path.posix.basename(normalized)
  const currentExt = path.posix.extname(currentBase)
  const proposedExt = path.posix.extname(trimmed)

  let nextBase: string
  if (!proposedExt) {
    nextBase = `${trimmed}${currentExt}`
  } else if (currentExt && proposedExt.toLowerCase() !== currentExt.toLowerCase()) {
    // Do not allow changing the file extension (for example .jpg -> .exe or .pdf).
    return null
  } else {
    nextBase = trimmed
  }

  const stem = currentExt ? nextBase.slice(0, -currentExt.length).trim() : nextBase.trim()
  if (!stem || stem.startsWith('.') || stem.endsWith('.')) return null
  if (Buffer.byteLength(nextBase, 'utf8') > 200) return null

  return dir && dir !== '.' ? `${dir}/${nextBase}` : nextBase
}
