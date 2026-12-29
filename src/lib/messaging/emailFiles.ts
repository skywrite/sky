import { z } from 'zod'
import { chatFileError } from '#universal/ai/chatFiles.ts'

export type EmailFileInfo = { name: string; size: number }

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
      files.set(path, { key, name, path, sha256, size: bytes })
    }
  }
  return [...files.values()]
}
