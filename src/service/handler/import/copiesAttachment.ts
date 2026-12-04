import type { ImportKind, ImportSource } from './readback.ts'

/**
 * Whether an import of `source` filed as `kind` copies the uploaded file(s)
 * into the day's attachments directory.
 *
 * Only imports that retain a copy in the day's attachments may offer to move
 * the original source file(s) to the Trash.
 */
export function copiesToDayAttachments(source: ImportSource, kind: ImportKind): boolean {
  switch (source) {
    case 'document':
      return kind === 'note'
    case 'video':
      return kind === 'video' || kind === 'journal'
    case 'audio':
      return kind === 'journal'
    case 'transcript':
      return kind === 'meeting' || kind === 'video' || kind === 'journal'
    case 'srt':
      return kind === 'video'
    case 'text':
      return kind === 'meeting' || kind === 'message' || kind === 'video'
    case 'image':
      return kind === 'message' || kind === 'note'
    case 'imessage-audio':
    case 'selection':
      return false
  }
}
