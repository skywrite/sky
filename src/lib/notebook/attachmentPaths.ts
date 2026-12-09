import * as path from 'node:path'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { safeAttachmentName } from './attachments.ts'

export interface AttachmentDestination {
  /** The directory the copy lands in, absolute */
  dir: string
  /** The day whose attachments hold it — set for day documents only */
  day?: string
}

/** The directory the files of a document (or of a file beside it) belong in. */
export function attachmentDestination(
  relativePath: string,
  userDataDir: string,
  attachmentsRoot = path.join(userDataDir, 'attachments'),
): AttachmentDestination {
  const time = parseTimePath(relativePath)
  if (time?.kind === 'day') {
    return { dir: path.join(attachmentsRoot, dayAttachmentsDir(time.date)), day: time.date.toString() }
  }
  return { dir: path.join(userDataDir, 'files', path.dirname(relativePath)) }
}

/**
 * Where a file named beside a document may be, in lookup order: for a day
 * document, the mirror then the day's attachments; for any other document,
 * `files/` (`DIR_FILES`) first, then legacy `<userDataDir>/` as fallback.
 */
export function attachmentCandidates(
  fileRelativePath: string,
  userDataDir: string,
  documentRelativePath?: string,
  attachmentsRoot = path.join(userDataDir, 'attachments'),
): string[] {
  const destination = attachmentDestination(fileRelativePath, userDataDir, attachmentsRoot)
  if (!destination.day) {
    return [path.join(userDataDir, 'files', fileRelativePath), path.join(userDataDir, fileRelativePath)]
  }
  const candidates = [path.join(userDataDir, fileRelativePath)]
  if (documentRelativePath) {
    const document = attachmentDestination(documentRelativePath, userDataDir, attachmentsRoot)
    const relative = path.relative(path.dirname(documentRelativePath), fileRelativePath)
    if (document.day === destination.day && relative && !relative.startsWith('../') && !path.isAbsolute(relative)) {
      candidates.push(path.join(destination.dir, relative))
      return candidates
    }
  }
  candidates.push(path.join(destination.dir, path.basename(fileRelativePath)))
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
