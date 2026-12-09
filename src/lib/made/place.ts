import * as path from 'node:path'
import { dayAttachmentsDir } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

/** The folder inside a day's files that holds what Sky made that day. */
export const MADE_FOLDER = 'sky-made'

/**
 * Where the things Sky makes on a day are kept: the day's own folder for them, beside what came in
 * that day. They are kept there, not on the Desktop, so tidying the Desktop cannot lose them.
 */
export function madeFolder(attachmentsRoot: string, day: PlainDate): string {
  return path.join(attachmentsRoot, dayAttachmentsDir(day), MADE_FOLDER)
}

/** A file kept with a day, as the day's Files page knows it. */
export interface DayPlace {
  /** The day, `YYYY-MM-DD` */
  day: string
  /** The folder inside the day's files, '' for the day itself */
  folder: string
}

/** The day a file is kept with, and the folder inside that day's files; null for a file kept anywhere else. */
export function dayPlaceOf(file: string, attachmentsRoot: string): DayPlace | null {
  const rel = path.relative(attachmentsRoot, path.dirname(file))
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  const [year, month, dayOfMonth, ...folders] = rel.split(path.sep)
  const day = `${year}-${month}-${dayOfMonth}`
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  try {
    return { day: new PlainDate(day).ymd, folder: folders.join('/') }
  } catch {
    return null
  }
}
