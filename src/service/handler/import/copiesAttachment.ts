import type { ImportKind, ImportSource } from './readback.ts'

/**
 * Whether an import of `source` filed as `kind` copies the uploaded file(s)
 * into the day's attachments directory.
 */
export function copiesToDayAttachments(source: ImportSource, kind: ImportKind): boolean {
  switch (source) {
    case 'document':
      return kind === 'note'
    case 'video':
      return kind === 'video' || kind === 'journal' || kind === 'moment'
    case 'media':
      return kind === 'moment'
    case 'audio':
      return kind === 'journal'
    case 'transcript':
      return kind === 'meeting' || kind === 'video' || kind === 'journal'
    case 'srt':
      return kind === 'video'
    case 'text':
      return kind === 'meeting' || kind === 'message' || kind === 'video'
    case 'image':
      return kind === 'message' || kind === 'note' || kind === 'moment'
    case 'imessage-audio':
    case 'selection':
      return false
  }
}

/**
 * Whether an import of `source` filed as `kind` may offer to move the located
 * original source file(s) to the OS Trash after filing.
 *
 * Imports that retain a copy in the day's attachments verify that copy on disk
 * first; voice memos and iMessage Audio clips do not copy audio into
 * attachments and instead verify that the filed document was saved on disk.
 */
export function canTrashSourceFile(source: ImportSource, kind: ImportKind): boolean {
  if (copiesToDayAttachments(source, kind)) return true
  if (source === 'audio')
    return kind === 'meeting' || kind === 'note' || kind === 'message' || kind === 'event' || kind === 'moment'
  if (source === 'imessage-audio') return kind === 'message'
  return false
}
