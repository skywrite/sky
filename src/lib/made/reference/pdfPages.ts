import * as path from 'node:path'
import { runExecutable } from '#lib/sys/mod.ts'

/** Draws a PDF's first pages into `dir`, at most `most` of them; the pictures' paths, in order. */
export type PdfPagesRenderer = (pdf: string, dir: string, most: number) => Promise<string[]>

/** The longer side of a drawn page, in pixels. */
const SIDE = 1440
const TIME_LIMIT_MS = 60_000

/** Run by the Mac's own script engine: PDFKit draws each page to `<dir>/<n>.png`. */
const DRAW_PAGES = `
ObjC.import('PDFKit')
ObjC.import('AppKit')
function run(argv) {
  const pdf = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]))
  if (pdf.isNil() || pdf.isLocked) return '0'
  const count = Math.min(Number(pdf.pageCount), Number(argv[2]))
  for (let i = 0; i < count; i++) {
    const page = pdf.pageAtIndex(i)
    const box = page.boundsForBox($.kPDFDisplayBoxCropBox).size
    const turned = page.rotation % 180 !== 0
    const width = turned ? box.height : box.width
    const height = turned ? box.width : box.height
    const scale = Number(argv[3]) / Math.max(width, height)
    const size = $.NSMakeSize(Math.round(width * scale), Math.round(height * scale))
    const image = page.thumbnailOfSizeForBox(size, $.kPDFDisplayBoxCropBox)
    const bitmap = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation)
    const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary)
    if (!png.writeToFileAtomically(argv[1] + '/' + (i + 1) + '.png', true)) return String(i)
  }
  return String(count)
}`

/** macOS draws a PDF's pages itself. Elsewhere there are no pictures, and the page shows the file's name. */
export const macPdfPages: PdfPagesRenderer = async (pdf, dir, most) => {
  if (process.platform !== 'darwin') return []
  const args = ['-l', 'JavaScript', '-e', DRAW_PAGES, pdf, dir, String(most), String(SIDE)]
  const drawn = await runExecutable('osascript', args, { timeout: TIME_LIMIT_MS })
  if (!drawn.success) throw new Error(drawn.stderr.trim() || 'The Mac could not draw this PDF.')
  return Array.from({ length: Number(drawn.stdout.trim()) || 0 }, (_, index) => path.join(dir, `${index + 1}.png`))
}

/** What the Finder shows for a file of any other kind: its first page, as the app that made it saved it. */
export async function macQuickLook(file: string, dir: string): Promise<string[]> {
  if (process.platform !== 'darwin') return []
  const args = ['-t', '-s', String(SIDE), '-o', dir, file]
  const drawn = await runExecutable('qlmanage', args, { timeout: TIME_LIMIT_MS })
  return drawn.success && /produced one thumbnail/.test(drawn.stdout)
    ? [path.join(dir, `${path.basename(file)}.png`)]
    : []
}
