import * as path from 'node:path'
import type { NotebookRoots } from '#shared/config/notebookRoots.ts'
import { isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import { isActionPath } from '#shared/nbfs/actionKinds.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { safeAttachmentName } from './attachments.ts'

export interface AttachmentDestination {
  /** The directory the copy lands in, absolute */
  dir: string
  /** The day whose attachments hold it — set for day documents only */
  day?: string
  /**
   * Optional subdirectory prefix relative to the day's attachments root
   * (e.g. `moments/Kite-Afternoon` for `actions/moments/Kite-Afternoon.md`).
   * Stored in frontmatter `attachments[].file` so day-level browsing and orphan
   * checks match disk paths directly.
   */
  prefix?: string
}

function momentSubfolderFor(relativePath: string): string | null {
  const normalized = relativePath.replaceAll('\\', '/')
  if (!isActionPath('moment', normalized) || !normalized.endsWith('.md')) return null
  const slug = path.posix.basename(normalized, '.md').trim()
  if (!slug || slug === '.' || slug === '..') return null
  return `moments/${slug}`
}

/** The directory the files of a document (or of a file beside it) belong in. */
export function attachmentDestination(
  relativePath: string,
  userDataDir: string,
  attachmentsRoot = path.join(userDataDir, 'attachments'),
): AttachmentDestination {
  const time = parseTimePath(relativePath)
  if (time?.kind === 'day') {
    const dayRoot = path.join(attachmentsRoot, dayAttachmentsDir(time.date))
    const prefix = momentSubfolderFor(relativePath)
    if (prefix) {
      return { dir: path.join(dayRoot, prefix), day: time.date.toString(), prefix }
    }
    return { dir: dayRoot, day: time.date.toString() }
  }
  return { dir: path.join(userDataDir, 'files', path.dirname(relativePath)) }
}

/**
 * Where a file named beside a document may be, in lookup order: for a day
 * document, the mirror then the day's attachments (including `moments/<slug>/`);
 * for any other document, `files/` (`DIR_FILES`) first, then legacy `<userDataDir>/`
 * as fallback.
 */
export function attachmentCandidates(
  fileRelativePath: string,
  data: string | NotebookRoots,
  documentRelativePath?: string,
  attachmentsRoot?: string,
): string[] {
  if (typeof data !== 'string') {
    if (
      !isRelativeAttachmentPath(fileRelativePath) ||
      (documentRelativePath !== undefined && !isRelativeAttachmentPath(documentRelativePath))
    )
      return []
    const candidates = attachmentCandidates(
      fileRelativePath,
      data.DIR_USER_DATA,
      documentRelativePath,
      data.DIR_DAY_ATTACHMENTS,
    )
    // Only the two portable roots can be mounted. Legacy mirrors may point into private state.
    return data.scope === 'self'
      ? candidates
      : candidates.filter(
          (file) => file.startsWith(data.DIR_FILES + path.sep) || file.startsWith(data.DIR_DAY_ATTACHMENTS + path.sep),
        )
  }
  const userDataDir = data
  attachmentsRoot ??= path.join(userDataDir, 'attachments')
  const time = parseTimePath(fileRelativePath)
  if (time?.kind !== 'day') {
    return [path.join(userDataDir, 'files', fileRelativePath), path.join(userDataDir, fileRelativePath)]
  }
  const day = time.date.toString()
  const dayRoot = path.join(attachmentsRoot, dayAttachmentsDir(time.date))
  const candidates = [path.join(userDataDir, fileRelativePath)]
  if (documentRelativePath) {
    const document = attachmentDestination(documentRelativePath, userDataDir, attachmentsRoot)
    const relative = path.relative(path.dirname(documentRelativePath), fileRelativePath)
    if (
      document.day === day &&
      relative &&
      relative !== '..' &&
      !relative.startsWith('../') &&
      !path.isAbsolute(relative)
    ) {
      candidates.push(path.join(dayRoot, relative))
      if (document.prefix && !relative.replaceAll('\\', '/').startsWith(`${document.prefix}/`)) {
        candidates.push(path.join(document.dir, relative))
      }
      return candidates
    }
  }
  candidates.push(path.join(dayRoot, path.basename(fileRelativePath)))
  return candidates
}

export function chatAttachmentPath(root: string, day: string, file: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || safeAttachmentName(file) !== file || /[/\\]/.test(file))
    throw new Error('Invalid chat attachment.')
  return path.join(root, dayAttachmentsDir(new PlainDate(day)), file)
}

export function chatFileLinkPath(root: string, url: string): string {
  const match = /^\/chat\/files\/(\d{4}-\d{2}-\d{2})\/([^/?#]+)(?:\?preview=1)?$/.exec(url)
  if (!match) throw new Error('Invalid chat attachment link.')
  return chatAttachmentPath(root, match[1]!, decodeURIComponent(match[2]!))
}
