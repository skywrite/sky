/**
 * Pure Markdown/frontmatter helpers for a Moment document on `/<ymd>/moments/<slug>`.
 */

import {
  type AttachmentEntry,
  readAttachmentEntries,
  readFrontmatter,
  updateAttachmentMetadata,
  writeValue,
} from '../frontmatter/model.ts'

/** A blank moment: personal type, ready for a title, photos, or a quick line. */
export const BLANK_MOMENT = '---\ntype: Moment\n---\n\n# \n'

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export interface MomentParts {
  /** YAML body between `---` lines, or null when no frontmatter block exists. */
  frontmatter: string | null
  /** Title text from the leading `# ` heading, falling back to frontmatter `summary:`. */
  title: string
  /** Markdown note/story prose after the leading `# ` heading. */
  body: string
}

function bodyOf(content: string): string {
  return content.replace(FRONTMATTER, '')
}

/** Raw text of the leading `# ` heading if one exists at the top of the document body. */
export function headingTitleOf(content: string): string {
  const lines = bodyOf(content).split(/\r?\n/)
  const firstNonBlank = lines.findIndex((line) => line.trim() !== '')
  if (firstNonBlank === -1 || !/^#(?:[ \t]|$)/.test(lines[firstNonBlank]!)) return ''
  return lines[firstNonBlank]!.replace(/^#[ \t]*/, '')
    .replace(/\s*#*\s*$/, '')
    .trim()
}

/** Split a Moment markdown document into frontmatter, title, and body prose for separate editing. */
export function splitMomentDocument(content: string): MomentParts {
  const fmMatch = content.match(FRONTMATTER)
  const frontmatter = fmMatch ? fmMatch[1]! : null
  const afterFm = fmMatch ? content.slice(fmMatch[0].length) : content
  const lines = afterFm.split(/\r?\n/)
  const firstNonBlank = lines.findIndex((line) => line.trim() !== '')

  let title = ''
  let bodyLines: string[]
  if (firstNonBlank !== -1 && /^#(?:[ \t]|$)/.test(lines[firstNonBlank]!)) {
    title = lines[firstNonBlank]!.replace(/^#[ \t]*/, '')
      .replace(/\s*#*\s*$/, '')
      .trim()
    bodyLines = lines.slice(firstNonBlank + 1)
  } else {
    bodyLines = firstNonBlank === -1 ? [] : lines.slice(firstNonBlank)
  }

  if (!title && frontmatter) {
    const summary = readFrontmatter(frontmatter).rows.find((row) => row.key === 'summary')
    if (typeof summary?.value === 'string') title = summary.value.trim()
  }

  while (bodyLines.length > 0 && bodyLines[0]!.trim() === '') bodyLines.shift()
  while (bodyLines.length > 0 && bodyLines.at(-1)!.trim() === '') bodyLines.pop()

  return {
    frontmatter,
    title,
    body: bodyLines.join('\n'),
  }
}

/** Recombine frontmatter, title, and body prose into canonical Moment markdown. */
export function composeMomentDocument({ frontmatter, title, body }: MomentParts): string {
  const cleanTitle = title.replace(/\r?\n/g, ' ').trim()
  const heading = cleanTitle ? `# ${cleanTitle}` : '# '
  const cleanBody = body.replace(/^(?:\r?\n)+/, '').replace(/(?:\r?\n)+$/, '')
  const bodyPart = cleanBody ? `${heading}\n\n${cleanBody}\n` : `${heading}\n`
  if (frontmatter === null || frontmatter.trim() === '') return bodyPart
  const cleanFm = frontmatter.replace(/\r?\n$/, '')
  return `---\n${cleanFm}\n---\n\n${bodyPart}`
}

/** Keep frontmatter `summary:` synced with the title when a `summary:` key is already present. */
export function syncMomentSummary(frontmatter: string | null, title: string): string | null {
  if (frontmatter === null) return null
  const clean = title.replace(/\r?\n/g, ' ').trim()
  if (!clean) return frontmatter
  const existing = readFrontmatter(frontmatter).rows.find((row) => row.key === 'summary')
  if (!existing) return frontmatter
  if (typeof existing.value === 'string' && existing.value.trim() === clean) return frontmatter
  return writeValue(frontmatter, 'summary', 'text', clean).replace(/\n$/, '')
}

/** The first `#` heading in plain words, falling back to frontmatter `summary:`; empty while blank. */
export function momentTitleOf(content: string): string {
  const heading = bodyOf(content).match(/^#[ \t]+(.*?)\s*#*\s*$/m)?.[1] ?? ''
  const fromHeading = heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|==|[*_`])/g, '')
    .trim()
  if (fromHeading) return fromHeading
  const fm = frontmatterOf(content)
  if (!fm) return ''
  const summary = readFrontmatter(fm).rows.find((row) => row.key === 'summary')
  return typeof summary?.value === 'string' ? summary.value.trim() : ''
}

/** Whether anything besides the title heading is written in the moment body. */
export function hasMomentBody(content: string): boolean {
  const lines = bodyOf(content).split(/\r?\n/)
  const title = lines.findIndex((line) => /^#(?:[ \t]|$)/.test(line))
  return lines.some((line, index) => index !== title && line.trim() !== '')
}

/** Debounce delay before saving; null when an unsaved blank moment has no title or body yet. */
export function saveDelay(content: string, created: boolean): number | null {
  if (created || hasMomentBody(content)) return 800
  return momentTitleOf(content) ? 2000 : null
}

/** The YAML body between `---` delimiters; null when none exists. */
export function frontmatterOf(content: string): string | null {
  return content.match(FRONTMATTER)?.[1] ?? null
}

/** Display time (or range) from frontmatter `when:` (`HH:MM` or `HH:MM – HH:MM`). */
export function momentTimeOf(frontmatter: string | null): string | null {
  const raw = frontmatter?.match(/^when:\s*['"]?([^\r\n'"]+)/m)?.[1]?.trim()
  if (!raw) return null
  const range = /^(?:\d{4}-\d{2}-\d{2}\s+)?(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/.exec(raw)
  if (range) return `${range[1]} – ${range[2]}`
  const single = /^(?:\d{4}-\d{2}-\d{2}\s+)?(\d{1,2}:\d{2})/.exec(raw)
  return single ? single[1]! : null
}

/** Build a canonical `When` string (`YYYY-MM-DD HH:MM` or `YYYY-MM-DD HH:MM - HH:MM`) from `HH:MM` capture times. */
export function momentWhenFromTimes(ymd: string, times: readonly string[]): string | null {
  const valid = times.filter((t) => /^\d{2}:\d{2}$/.test(t)).toSorted()
  if (valid.length === 0) return null
  const first = valid[0]!
  const last = valid.at(-1)!
  return last > first ? `${ymd} ${first} - ${last}` : `${ymd} ${first}`
}

/** Extract `HH:MM` from an EXIF-prefixed filename like `2026-06-14_15-42_Park-Walk.jpg` or `moments/Park-Walk/2026-06-14_15-42_Park-Walk.jpg`. */
export function exifTimeFromFilename(filename: string): string | null {
  const base = filename.split('/').pop() ?? filename
  const match = /^\d{4}-\d{2}-\d{2}_(\d{2})-(\d{2})(?:[_.-]|$)/.exec(base)
  return match ? `${match[1]}:${match[2]}` : null
}

/** People currently listed in frontmatter `who:`. */
export function whoListOf(frontmatter: string | null): string[] {
  if (!frontmatter) return []
  const row = readFrontmatter(frontmatter).rows.find((item) => item.key === 'who')
  if (!row) return []
  return Array.isArray(row.value) ? row.value : row.value ? [row.value] : []
}

/**
 * People tagged on visual attachments (`attachments[].rel`, excluding `places/` and `groups/`/`projects/`)
 * who are not yet in the moment's document-level `who:` field.
 */
export function untaggedPhotoPeople(entries: readonly AttachmentEntry[], who: readonly string[]): string[] {
  const existing = new Set(who.map((name) => name.trim().toLowerCase()))
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of entries) {
    for (const ref of entry.rel) {
      const trimmed = ref.trim()
      if (!trimmed || trimmed.includes('/')) continue
      const key = trimmed.toLowerCase()
      if (existing.has(key) || seen.has(key)) continue
      seen.add(key)
      out.push(trimmed)
    }
  }
  return out
}

/** Add a person to document-level `who:` without duplicating existing entries. */
export function appendWho(frontmatter: string, person: string): string {
  const current = whoListOf(frontmatter)
  if (current.some((name) => name.toLowerCase() === person.trim().toLowerCase())) return frontmatter
  return writeValue(frontmatter, 'who', 'people', [...current, person.trim()])
}

/** Fill `where:` from a dropped photo's GPS place ref when `where:` is not yet set. */
export function fillWhereIfBlank(frontmatter: string, placeRef: string): string {
  const row = readFrontmatter(frontmatter).rows.find((item) => item.key === 'where')
  const hasWhere = row && (Array.isArray(row.value) ? row.value.length > 0 : row.value.trim().length > 0)
  if (hasWhere) return frontmatter
  return writeValue(frontmatter, 'where', 'places', [placeRef])
}

/**
 * Apply an attachment metadata update on a Moment document, automatically promoting newly tagged
 * photo/video people into document-level `who:` and filling blank `where:` from newly tagged places.
 */
export function applyMomentAttachmentPatch(
  frontmatter: string,
  targetFile: string,
  patch: { rel?: string[]; caption?: string },
): string {
  const prevEntry = readAttachmentEntries(frontmatter).find((entry) => entry.file === targetFile)
  let next = updateAttachmentMetadata(frontmatter, targetFile, patch)
  if (patch.rel) {
    const prevSet = new Set((prevEntry?.rel ?? []).map((name) => name.trim().toLowerCase()))
    for (const raw of patch.rel) {
      const ref = raw.trim()
      if (!ref || prevSet.has(ref.toLowerCase())) continue
      if (/^places\//i.test(ref)) next = fillWhereIfBlank(next, ref)
      else if (!ref.includes('/')) next = appendWho(next, ref)
    }
  }
  return next
}

/** Current tags listed in frontmatter `tags:`. */
export function tagListOf(frontmatter: string | null): string[] {
  if (!frontmatter) return []
  const row = readFrontmatter(frontmatter).rows.find((item) => item.key === 'tags')
  if (!row) return []
  return Array.isArray(row.value) ? row.value : row.value ? [row.value] : []
}

/** Merge enriched tags additively into frontmatter `tags:`, skipping duplicates and any user-removed tags. */
export function mergeMomentTags(
  frontmatter: string,
  incoming: readonly string[],
  suppressed: ReadonlySet<string> = new Set(),
): string {
  const existing = tagListOf(frontmatter)
  const seen = new Set(existing.map((tag) => tag.trim().toLowerCase()))
  const added: string[] = []
  for (const raw of incoming) {
    const tag = raw.trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key) || suppressed.has(key)) continue
    seen.add(key)
    added.push(tag)
  }
  if (added.length === 0) return frontmatter
  return writeValue(frontmatter, 'tags', 'tags', [...existing, ...added])
}

/** Derive a clean fallback title from the first dropped filename when creating a photo-first moment. */
export function titleFromMediaFiles(files: readonly { name: string }[]): string {
  for (const file of files) {
    const stem = file.name
      .replace(/\.[^.]+$/, '')
      .replace(/^\d{4}-\d{2}-\d{2}(?:[_-]\d{2}-?\d{2}(?:\d{2})?)?[_-]?/, '')
      .trim()
    if (!stem) continue
    if (/^(?:IMG|DSC|DSCF|PXL|MVIMG|VID|MOV|DCIM|PHOTO|VIDEO|SCREENSHOT)[-_ ]?\d+/i.test(stem)) continue
    const clean = stem.replace(/[-_]+/g, ' ').trim()
    if (clean.length > 0) return clean
  }
  return 'Moment'
}
