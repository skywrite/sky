import * as path from 'node:path'
import { resolveFilePath } from '#commands/lib/chat/resolveReadFile.ts'
import { digest, readArtifact } from '#lib/computerUse/files.ts'
import {
  attachmentDescription,
  attachmentPreviewUrl,
  emailFileError,
  type DraftAttachment,
  type EmailFileInfo,
} from '#lib/messaging/emailFiles.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import { fileContentType } from '#shared/fs/fileContentType.ts'
import { MAX_CHAT_FILE_BYTES, MAX_CHAT_FILES } from '#universal/ai/chatFiles.ts'
import type { MimeAttachment } from './mime.ts'

export { attachmentDescription }

export type ReviewedMimeAttachment = MimeAttachment & { url?: string }

export function attachmentInfo({ filename, data, url }: ReviewedMimeAttachment): EmailFileInfo {
  return { name: filename, size: data.byteLength, ...(url ? { url } : {}) }
}

export function emailFilePaths(paths: readonly string[], cwd: string) {
  return paths.map((file) => {
    if (!file.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(file))
      throw new SendError('Choose a valid local file path. Nothing was saved or sent.')
    return { path: resolveFilePath(file, cwd) }
  })
}

/** Verify local paths requested on a Ghostwriter draft and return digest-bound attachment metadata. */
export async function resolveDraftAttachments(
  paths: readonly string[],
  cwd: string,
  attachmentsRoot?: string,
): Promise<DraftAttachment[]> {
  if (!paths.length) return []
  const requested = emailFilePaths(paths, cwd)
  const deduped: { path: string }[] = []
  const seen = new Set<string>()
  for (const entry of requested) {
    if (seen.has(entry.path)) continue
    seen.add(entry.path)
    deduped.push(entry)
  }
  const files = await readEmailFiles(deduped)
  return files.map((file, index) => {
    const filePath = deduped[index]!.path
    const sha256 = digest(file.data)
    const url = attachmentPreviewUrl(filePath, attachmentsRoot)
    return {
      key: `draft:${index}:${sha256}`,
      name: file.filename,
      size: file.data.byteLength,
      sha256,
      path: filePath,
      ...(url ? { url } : {}),
    }
  })
}

/** Hold the approved bytes privately. Never reopen a path at send time or put file data in the review. */
export async function readEmailFiles(
  sources: readonly (File | { path: string; sha256?: string; url?: string })[],
): Promise<ReviewedMimeAttachment[]> {
  const files: ReviewedMimeAttachment[] = []
  let remaining = MAX_CHAT_FILE_BYTES
  if (sources.length > MAX_CHAT_FILES)
    throw new SendError('Choose up to ' + MAX_CHAT_FILES + ' files. Nothing was saved or sent.')
  for (const source of sources) {
    const filename = source instanceof File ? source.name : path.basename(source.path)
    let data: Uint8Array
    if (source instanceof File) {
      if (source.size > remaining)
        throw new SendError('Adding ' + filename + ' exceeds 20 MB. Choose fewer files. Nothing was saved or sent.')
      data = new Uint8Array(await source.arrayBuffer())
    } else {
      try {
        data = (await readArtifact(source.path, source.sha256, remaining)).data
      } catch {
        const fix = source.sha256
          ? 'It changed or is unavailable. Select the file again.'
          : 'Choose a readable, nonempty file and keep the total under 20 MB.'
        throw new SendError('Could not attach ' + filename + '. ' + fix + ' Nothing was saved or sent.')
      }
    }
    const type = source instanceof File ? source.type.split(';')[0] : undefined
    const url = source instanceof File ? undefined : source.url
    files.push({ filename, contentType: type || fileContentType(filename), data, ...(url ? { url } : {}) })
    remaining -= data.byteLength
  }
  const problem = emailFileError(files.map(attachmentInfo))
  if (problem) throw new SendError(problem + ' Nothing was saved or sent.')
  return files
}
