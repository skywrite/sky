import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { Document } from '#shared/models/Markdown/mod.ts'
import type { ReferenceSource } from './types.ts'

/** Where the things a record points at are on this Mac. */
export interface ReferencePlaces {
  /** The notebook's root */
  notebook: string
  /** The media folder: the files kept with the notebook */
  media: string
}

const PICTURE = /\.(png|jpe?g|gif|webp|avif|heic|heif|tiff?|svg|bmp)$/i
export const isPicture = (file: string): boolean => PICTURE.test(file)
export const isPdf = (file: string): boolean => /\.pdf$/i.test(file)

/** The files on this Mac a record points at: the note itself, or its files. None for a thing kept elsewhere. */
export function filesOf(source: ReferenceSource, places: ReferencePlaces): string[] {
  if (source.kind === 'note') return [path.join(places.notebook, source.path)]
  if (source.kind === 'url') return []
  return source.paths.map((file) => (path.isAbsolute(file) ? file : path.join(places.media, file)))
}

/** The path a record keeps for a file: under the media folder when it is in it, so it holds on another Mac too. */
export function keptPath(file: string, places: ReferencePlaces): string {
  const inside = path.relative(places.media, file)
  return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? inside : file
}

export async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** A note is a set of pictures when it has at least this many, with no more than this much text to each. */
const SET_OF = 3
const TEXT_EACH = 1200

/**
 * The pictures of a note that is a set of them, in the note's order; null for a note that is read. Its
 * frontmatter names them from the media folder's `files/` or from the note's own folder, and they are
 * looked for in both.
 */
export async function pictureSet(source: ReferenceSource, places: ReferencePlaces): Promise<string[] | null> {
  if (source.kind !== 'note') return null
  let note: Document
  try {
    note = Document.fromMarkdown(await readFile(path.join(places.notebook, source.path), 'utf8'))
  } catch {
    return null
  }
  const named = note.attachments.map(({ file }) => file).filter(isPicture)
  if (named.length < SET_OF || note.markdown.length > named.length * TEXT_EACH) return null
  const beside = path.dirname(source.path)
  const found = await Promise.all(
    named.map(async (file) => {
      const candidates = [
        path.join(places.media, 'files', file),
        path.join(places.media, 'files', beside, file),
        path.join(places.notebook, beside, file),
        path.join(places.media, file),
        path.join(places.media, beside, file),
      ]
      for (const candidate of candidates) if (await isFile(candidate)) return candidate
      return null
    }),
  )
  const pictures = found.filter((file) => file !== null)
  return pictures.length >= SET_OF ? pictures : null
}
