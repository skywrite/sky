import { z } from 'zod'
import { chatFileError } from '#universal/ai/chatFiles.ts'

export const attachmentDescription =
  'Exact local file paths to attach, including paths from google_email_attachments_download. Up to 10 files and 20 MB total. Use only files the owner requested.'

export type EmailFileInfo = { name: string; size: number; url?: string }

/** Safe client-side reference to a server-verified chat or draft file (never exposes a raw server path). */
export type EmailFileRef = EmailFileInfo & { key: string; path?: string; sha256?: string }

export const DraftAttachmentSchema = z.object({
  key: z.string().min(1).max(200),
  name: z.string().min(1).max(255),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  path: z.string().min(1),
  url: z.string().min(1).optional(),
})
export type DraftAttachment = z.infer<typeof DraftAttachmentSchema>

export function emailFileError(files: readonly EmailFileInfo[]) {
  for (const { name } of files) {
    if (!name.trim() || name === '.' || name === '..' || /[\\/\p{Cc}\p{Bidi_Control}]/u.test(name))
      return 'Choose a file with a name free of path separators and control characters.'
    if (new TextEncoder().encode(name).length > 255) return 'Shorten the filename for ' + name + ' and try again.'
  }
  return chatFileError(files)
}

const download = z.object({
  path: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

export type EmailDownload = EmailFileInfo & { key: string; path: string; sha256: string }

/** Browser-safe preview link when a local file lives inside the day attachments tree; undefined otherwise. */
export function attachmentPreviewUrl(filePath: string, attachmentsRoot?: string): string | undefined {
  const normalized = filePath.replaceAll('\\', '/')
  if (attachmentsRoot) {
    const root = attachmentsRoot.replaceAll('\\', '/').replace(/\/+$/, '')
    if (!normalized.startsWith(root + '/')) return undefined
    const rel = normalized.slice(root.length + 1)
    const match = /^(\d{4})\/(\d{2})\/(\d{2})\/(.+)$/.exec(rel)
    if (!match) return undefined
    const segments = match[4]!.split('/')
    if (segments.some((s) => !s || s === '.' || s === '..')) return undefined
    return `/day/${match[1]}-${match[2]}-${match[3]}/files/${segments.map(encodeURIComponent).join('/')}`
  }
  const match = /(?:^|\/)attachments\/(\d{4})\/(\d{2})\/(\d{2})\/(.+)$/.exec(normalized)
  if (!match) return undefined
  const segments = match[4]!.split('/')
  if (segments.some((s) => !s || s === '.' || s === '..')) return undefined
  return `/day/${match[1]}-${match[2]}-${match[3]}/files/${segments.map(encodeURIComponent).join('/')}`
}

const NEGATED_ATTACHMENT =
  /\b(?:no|without|not|never|didn['’]t|did not|don['’]t|do not|has no|had no|have no)\s+(?:any\s+|an?\s+|the\s+)?(?:pdf|pdfs|attachment|attachments|file|files|attached)(?:\s+(?:pdf|pdfs|attachment|attachments|file|files|attached))?\b/i
const MENTIONS_PDF =
  /\b(?:attached|attaching|attachment|attachments|enclosed|enclosing)\b[^.!?\n]{0,60}\bpdfs?\b|\bpdfs?\b[^.!?\n]{0,60}\b(?:attached|attaching|attachment|enclosed)\b|\b(?:in|into|as|with|here['’]?s|see|review|compiled|combined|put|sending|sent)\s+(?:the\s+|this\s+|one\s+|an?\s+|my\s+|our\s+)?(?:[a-z0-9-]+\s+){0,3}pdfs?\b|\.pdf\b/i
const MENTIONS_GENERIC =
  /\b(?:attached|attaching|attachment|attachments|enclosed|enclosing)\b|\b(?:attached|enclosed)\s+(?:is|are|here|below)\b|\bsee\s+(?:the\s+)?(?:attached|spreadsheet|slide deck|deck|zip|csv)\b/i

/** Detect when draft wording promises an attachment or PDF while zero files are attached. */
export function mentionsAttachment(text: string): { kind: 'pdf' | 'file' } | null {
  if (!text.trim()) return null
  // Ignore quoted reply blocks or explicit statements that there is no attachment.
  const ownLines = text
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n')
  if (!ownLines.trim()) return null
  const stripped = ownLines.replace(new RegExp(NEGATED_ATTACHMENT.source, 'gi'), ' ')
  if (MENTIONS_PDF.test(stripped)) return { kind: 'pdf' }
  if (MENTIONS_GENERIC.test(stripped)) return { kind: 'file' }
  return null
}

/** Resolve a picker selection from this conversation's verified download receipts on both sides of the wire. */
export function emailDownloads(runs: readonly { tool: string; output?: unknown; callId?: string }[]): EmailDownload[] {
  const files = new Map<string, EmailDownload>()
  for (const { tool, output, callId } of runs) {
    if (tool !== 'google_email_attachments_download' || !callId || !output || typeof output !== 'object') continue
    if (!('files' in output) || !Array.isArray(output.files)) continue
    for (const [index, item] of output.files.entries()) {
      const file = download.safeParse(item).data
      if (!file) continue
      const { path, sha256, bytes } = file
      const name = path.split('/').at(-1)!
      const key = [callId, index, sha256].join(':')
      const url = attachmentPreviewUrl(path)
      files.set(path, { key, name, path, sha256, size: bytes, ...(url ? { url } : {}) })
    }
  }
  return [...files.values()]
}
