import * as path from 'node:path'
import { digest, readArtifact } from '#lib/computerUse/files.ts'
import {
  attachmentPreviewUrl,
  emailDownloads,
  type EmailDownload,
  type EmailFileRef,
} from '#lib/messaging/emailFiles.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { MAX_CHAT_FILE_BYTES } from '#universal/ai/chatFiles.ts'
import type { Thread } from './mod.ts'

const DAY_ATTACHMENT_LINK =
  /(?:\/attachments\/(\d{4})\/(\d{2})\/(\d{2})\/|\/(?:day|chat\/files)\/(\d{4})-(\d{2})-(\d{2})\/(?:files\/)?)([^\s)>#?"']+)/g

function decodeSegments(raw: string): string[] | null {
  const parts = raw.split('/')
  const decoded: string[] = []
  for (const part of parts) {
    if (!part) continue
    let value: string
    try {
      value = decodeURIComponent(part)
    } catch {
      return null
    }
    if (
      !value ||
      value === '.' ||
      value === '..' ||
      value.includes('/') ||
      value.includes('\\') ||
      /\p{Cc}/u.test(value)
    )
      return null
    decoded.push(value)
  }
  return decoded.length ? decoded : null
}

function candidateDayFiles(thread: Thread): { date: string; segments: string[] }[] {
  const found: { date: string; segments: string[] }[] = []
  const seen = new Set<string>()
  const push = (date: string, segments: string[] | null) => {
    if (!segments?.length) return
    const key = `${date}/${segments.join('/')}`.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    found.push({ date, segments })
  }

  const startDay = thread.session.startTime.plainDate.ymd
  for (const attachment of thread.session.sessionAttachments ?? []) {
    const file = attachment.file.trim()
    if (!file) continue
    push(startDay, decodeSegments(file))
  }

  for (const turn of thread.session.turns) {
    const content = typeof turn.content === 'string' ? turn.content : ''
    if (!content) continue
    for (const match of content.matchAll(DAY_ATTACHMENT_LINK)) {
      const date = match[1] ? `${match[1]}-${match[2]}-${match[3]}` : `${match[4]}-${match[5]}-${match[6]}`
      const rel = match[7]?.replace(/[.,;:]+$/, '') ?? ''
      push(date, decodeSegments(rel))
    }
  }
  return found
}

/**
 * Collect all server-verified files eligible to attach to an email in this chat:
 * Gmail attachment downloads, files attached to drafts via me_voice, and safe files
 * under the day attachments root referenced in this thread.
 */
export async function threadEmailFiles(
  thread: Thread,
  drafts: readonly WritingDraftView[],
  attachmentsRoot?: string,
): Promise<EmailDownload[]> {
  const byPath = new Map<string, EmailDownload>()
  const byKey = new Set<string>()
  const add = (file: EmailDownload) => {
    const resolved = path.resolve(file.path)
    if (byPath.has(resolved) || byKey.has(file.key)) return
    byPath.set(resolved, file)
    byKey.add(file.key)
  }

  for (const file of emailDownloads(thread.runs)) {
    const url = file.url ?? attachmentPreviewUrl(file.path, attachmentsRoot)
    add({ ...file, ...(url ? { url } : {}) })
  }

  for (const draft of drafts) {
    for (const file of draft.input.attachments ?? []) {
      const url = file.url ?? attachmentPreviewUrl(file.path, attachmentsRoot)
      add({
        key: file.key,
        name: file.name,
        size: file.size,
        sha256: file.sha256,
        path: file.path,
        ...(url ? { url } : {}),
      })
    }
  }

  if (attachmentsRoot) {
    const root = path.resolve(attachmentsRoot)
    for (const { date, segments } of candidateDayFiles(thread)) {
      const [year, month, day] = date.split('-')
      const candidate = path.resolve(root, year!, month!, day!, ...segments)
      if (!candidate.startsWith(root + path.sep) || byPath.has(candidate)) continue
      try {
        const { data } = await readArtifact(candidate, undefined, MAX_CHAT_FILE_BYTES)
        const sha256 = digest(data)
        const name = segments.at(-1)!
        const url = `/day/${date}/files/${segments.map(encodeURIComponent).join('/')}`
        add({ key: `chat:${sha256}`, name, size: data.byteLength, sha256, path: candidate, url })
      } catch {
        // Missing, unreadable, empty, symlink, or oversized references are simply not attachable.
      }
    }
  }

  return [...byPath.values()]
}

/** Browser-safe view of a server-verified chat file (never exposes a local filesystem path). */
export function publicEmailFile({ key, name, size, url }: EmailDownload): EmailFileRef {
  return { key, name, size, ...(url ? { url } : {}) }
}
