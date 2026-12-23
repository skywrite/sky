import { createHash } from 'node:crypto'
import { copyFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { exportMarkdownPdf } from '#lib/markdownPdf/mod.ts'
import { googleFiles, type RemoteFiles } from './google.ts'
import { macPdfPages, macQuickLook, type PdfPagesRenderer } from './pdfPages.ts'
import { filesOf, isFile, isPdf, isPicture, pictureSet, type ReferencePlaces } from './sources.ts'
import type { ReferenceRecord } from './types.ts'

/** As many pages as are drawn: enough to know a deck by, and to flip through under a pointer. */
export const MOST_PAGES = 15
/** A set of loose pictures is known by four of them side by side. */
const COVER_OF = 4

/** The pictures a source gives, before Sky makes its own sizes of them. */
export interface Drawing {
  /** One per page, in order */
  pages: string[]
  /** The pictures a cover of their own is put together from, for a set that has no first page */
  cover?: string[]
}

export interface Painter {
  /** Whether looking at the source asks another computer */
  remote: (record: ReferenceRecord) => boolean
  /** What the source is at now, a name that changes when it does. Null when it is gone. */
  version: (record: ReferenceRecord) => Promise<string | null>
  /** Draw the source's pages into `dir`. None when nothing can draw it. */
  draw: (record: ReferenceRecord, dir: string) => Promise<Drawing>
}

export interface PainterTools {
  google?: RemoteFiles
  pdfPages?: PdfPagesRenderer
  quickLook?: (file: string, dir: string) => Promise<string[]>
  /** Print a note to a PDF at `out` */
  printNote?: (note: string, out: string) => Promise<void>
}

/** Goes up when the drawing itself changes, so everything is drawn again once. */
const DRAWING = 1
const named = (...facts: (string | number)[]) =>
  createHash('sha256')
    .update([DRAWING, ...facts].join('\n'))
    .digest('hex')
    .slice(0, 16)

/** How a reference file is turned into pictures, by where it is and what it is. */
export function createPainter(places: ReferencePlaces, tools: PainterTools = {}): Painter {
  const pdfPages = tools.pdfPages ?? macPdfPages
  const quickLook = tools.quickLook ?? macQuickLook
  const google = tools.google ?? googleFiles(pdfPages)
  const printNote =
    tools.printNote ??
    (async (note: string, out: string) => {
      await exportMarkdownPdf(note, { output: out })
    })

  const drawFiles = async (files: string[], dir: string): Promise<Drawing> => {
    const pages: string[] = []
    for (const [index, file] of files.entries()) {
      const room = MOST_PAGES - pages.length
      if (room <= 0) break
      if (!(await isFile(file))) continue
      if (isPicture(file)) {
        // Copied first: the original may be replaced or moved while it is being drawn.
        const copy = path.join(dir, `picture-${index}${path.extname(file).toLowerCase()}`)
        await copyFile(file, copy)
        pages.push(copy)
      } else pages.push(...(isPdf(file) ? await pdfPages(file, dir, room) : await quickLook(file, dir)))
    }
    const loose = files.length > 1 && files.every(isPicture)
    return { pages, ...(loose && pages.length >= COVER_OF ? { cover: pages.slice(0, COVER_OF) } : {}) }
  }

  return {
    remote: (record) => record.source.kind === 'url',

    async version(record) {
      const { source } = record
      if (source.kind === 'url') return named('url', source.url, (await google.version(source.url)) ?? 'not looked at')
      const files = [...filesOf(source, places), ...((await pictureSet(source, places)) ?? [])]
      const facts = await Promise.all(
        files.map(async (file) => {
          try {
            const { mtimeMs, size } = await stat(file)
            return [file, mtimeMs, size].join('\t')
          } catch {
            return null
          }
        }),
      )
      const there = facts.filter((fact) => fact !== null)
      return there.length > 0 ? named('files', ...there) : null
    },

    async draw({ source }, dir) {
      if (source.kind === 'url') return { pages: await google.draw(source.url, dir, MOST_PAGES) }
      if (source.kind === 'files') return drawFiles(filesOf(source, places), dir)
      const pictures = await pictureSet(source, places)
      if (pictures) return drawFiles(pictures, dir)
      const printed = path.join(dir, 'note.pdf')
      await printNote(path.join(places.notebook, source.path), printed)
      return { pages: await pdfPages(printed, dir, MOST_PAGES) }
    },
  }
}
