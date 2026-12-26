import { parentPort, workerData } from 'node:worker_threads'
import { getDocumentProxy, inspectPages, renderPageAsImage } from 'unpdf'

export interface PdfWindowRequest {
  data: Uint8Array
  start: number
  offset: number
  single: boolean
  search?: string
  focused: boolean
  maxChars: number
}

export interface OriginalPageRequest {
  data: Uint8Array
  page: number
}

export interface OriginalPage {
  page: number
  totalPages: number
  image: Uint8Array
}

interface Page {
  page: number
  text: string
  image?: Uint8Array
}

export interface PdfWindow {
  totalPages: number
  through: number
  pages: Page[]
  gaps: number[]
  /** Pages read as text whose pictures were left out. */
  figures: number[]
  more?: { page: number; offset: number }
}

// Bound local work even for files with little searchable text.
// The page limit stays above what the character budget of a read holds, so that budget decides what fits.
const IMAGE_PAGES = 3
const PAGES = 300
const SEARCH_MATCHES = 24

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>
type PdfPage = Awaited<ReturnType<Pdf['getPage']>>

async function pageText(page: PdfPage) {
  const { items } = await page.getTextContent()
  const lines: string[] = []
  for (const item of items) {
    if (!('str' in item)) continue
    lines.push(item.str)
    if (item.hasEOL) lines.push('\n')
  }
  // Form values and margin comments do not necessarily appear in the page's text layer.
  const annotations = await page.getAnnotations().catch(() => [])
  for (const field of annotations) {
    if (field.subtype === 'Widget') {
      if (field.fieldName && field.fieldValue != null && !field.password)
        lines.push(`\n${field.fieldName}: ${field.fieldValue}`)
    } else if (field.contentsObj?.str) lines.push(`\n[${field.subtype} annotation] ${field.contentsObj.str}`)
  }
  return lines.join('').trim()
}

async function render(pdf: Pdf, page: PdfPage, edge = 1800, quality = 0.9) {
  const { width, height } = page.getViewport({ scale: 1 })
  return renderPageAsImage(pdf, page.pageNumber, {
    canvasImport: () => import('@napi-rs/canvas'),
    scale: edge / Math.max(width, height),
    // The budget includes source-resolution masks and intermediate canvases, even at a small output scale.
    maxCanvasPixels: 32_000_000,
    format: 'jpeg',
    quality,
  })
}

// One explicitly selected page, bounded by both pixels and 1 MiB of base64 in chat.
// Render directly from the page so a broken text layer cannot prevent visual inspection.
async function originalPage(pdf: Pdf, page: number) {
  const source = await pdf.getPage(page)
  for (const [edge, quality] of [
    [1800, 0.9],
    [1400, 0.78],
    [1050, 0.72],
  ] as const) {
    const image = await render(pdf, source, edge, quality)
    if (image.byteLength <= 768 * 1024) return { page, totalPages: pdf.numPages, image }
  }
  throw new Error('Page image exceeds the chat limit')
}

/** A search returns one passage per matching page. Exact pages can then be opened by number. */
function passage(text: string, search: string) {
  const flat = text.replace(/\s+/gu, ' ')
  const at = flat.toLowerCase().indexOf(search.toLowerCase().replace(/\s+/gu, ' '))
  if (at < 0) return ''
  const start = Math.max(0, at - 180)
  const end = at + search.length + 300
  return (start ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '')
}

async function read(request: PdfWindowRequest | OriginalPageRequest): Promise<PdfWindow | OriginalPage> {
  const pdf = await getDocumentProxy(request.data, { verbosity: 0, maxImageSize: 32_000_000 })
  try {
    const totalPages = pdf.numPages
    if (!totalPages || ('page' in request ? request.page : request.start) > totalPages)
      throw new Error(`This PDF has ${totalPages} pages. Choose a page from 1 to ${totalPages}.`)
    if ('page' in request) return await originalPage(pdf, request.page)
    const { start, single, search, focused } = request
    const result: PdfWindow = { totalPages, through: start - 1, pages: [], gaps: [], figures: [] }
    let room = request.maxChars
    let pictures = 0
    const last = single ? start : totalPages
    for (let n = start; n <= last; n++) {
      const offset = n === start ? request.offset : 0
      if (n - start >= PAGES || (search && result.pages.length >= SEARCH_MATCHES) || room < 500) {
        result.more = { page: n, offset: 0 }
        break
      }
      const page = await pdf.getPage(n).catch(() => undefined)
      if (!page) {
        result.gaps.push(n)
        result.through = n
        continue
      }
      try {
        const text = await pageText(page).catch(() => '')
        const scanned = !text || text.includes('�') || (focused && single)
        // A search looks for pictures only where a page has almost no text of its own.
        const pictured =
          !scanned &&
          (!search || text.length < 160) &&
          (await inspectPages(pdf, { pages: [n] })
            .then(({ pages }) => (pages[0]?.imageCoverage ?? 0) > 0.15)
            .catch(() => true))
        const needsImage = scanned || ((focused || text.length < 160) && pictured)
        if (search) {
          const match = passage(text, search)
          if (match.length > room) {
            result.more = { page: n, offset: 0 }
            break
          }
          if (needsImage) result.gaps.push(n)
          if (match) {
            result.pages.push({ page: n, text: match })
            room -= match.length
          }
          result.through = n
          continue
        }
        if (needsImage && pictures >= IMAGE_PAGES) {
          result.more = { page: n, offset: 0 }
          break
        }
        // Keep ordinary pages together. Split only if the page cannot fit on its own.
        if (result.pages.length && text.length > room) {
          result.more = { page: n, offset: 0 }
          break
        }
        let end = Math.min(text.length, offset + room)
        if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end]!)) end--
        const entry: Page = { page: n, text: text.slice(offset, end) }
        if (needsImage) {
          entry.image = await render(pdf, page).catch(() => undefined)
          if (entry.image) pictures++
          else result.gaps.push(n)
        } else if (pictured) result.figures.push(n)
        result.pages.push(entry)
        result.through = n
        room -= entry.text.length
        if (end < text.length) {
          result.more = { page: n, offset: end }
          break
        }
      } finally {
        page.cleanup()
      }
    }
    return result
  } finally {
    await pdf.loadingTask.destroy()
  }
}

try {
  parentPort!.postMessage(await read(workerData))
} catch (error) {
  const message = error instanceof Error ? error.message : ''
  parentPort!.postMessage({
    error: /password/i.test(message)
      ? 'This PDF is password protected. Provide an unlocked copy.'
      : message.startsWith('This PDF has ')
        ? message
        : 'page' in workerData
          ? `Could not render PDF page ${workerData.page} within the chat limits. Retry without originals for text or provide a smaller image.`
          : 'Could not parse this PDF. Try exporting a fresh PDF or supply the relevant pages as images.',
  })
}
