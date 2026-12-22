import { Buffer } from 'node:buffer'
import * as path from 'node:path'
import {
  PANDOC_EXTENSIONS,
  PDF_EXTENSIONS,
  SPREADSHEET_EXTENSIONS,
  TEXT_EXTENSIONS,
  TEXTUTIL_EXTENSIONS,
} from '#lib/documents/loadDocument.ts'

const formats = [PDF_EXTENSIONS, TEXT_EXTENSIONS, TEXTUTIL_EXTENSIONS, PANDOC_EXTENSIONS, SPREADSHEET_EXTENSIONS]

/** Only advertise formats we can open. HTML responses can be Slack sign-in pages. */
export function slackDocumentExtension(name: string, filetype?: string): string | undefined {
  const ext = path.extname(name).toLowerCase() || (filetype ? `.${filetype.toLowerCase()}` : '')
  if (ext === '.html' || ext === '.htm') return undefined
  return formats.some((extensions) => extensions.has(ext)) ? ext : undefined
}

const packageBody = new Map([
  ['.docx', 'word/document.xml'],
  ['.pptx', 'ppt/presentation.xml'],
  ['.xlsx', 'xl/workbook.xml'],
  ['.odt', 'content.xml'],
])

/** Check the original bytes before publishing or handing a download to a local converter. */
export async function matchesSlackDocument(data: Uint8Array, ext: string): Promise<boolean> {
  if (!data.length) return false
  const head = Buffer.from(data.subarray(0, 8192))
  if (ext === '.pdf') return head.subarray(0, 5).toString() === '%PDF-'
  if (ext === '.doc' || ext === '.xls') return head.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1'
  if (ext === '.rtf') return head.subarray(0, 5).toString() === '{\\rtf'
  if (TEXT_EXTENSIONS.has(ext))
    return !head.includes(0) && !/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(head.toString())
  if (head.subarray(0, 4).toString('hex') !== '504b0304') return false
  const body = packageBody.get(ext)
  if (!body) return true
  // Check the ZIP directory without inflating any entries. A ZIP alone cannot identify a Word document.
  const { unzipSync } = await import('fflate')
  let found = false
  try {
    unzipSync(data, {
      filter(entry) {
        if (entry.name === body && entry.originalSize > 0) found = true
        return false
      },
    })
    return found
  } catch {
    return false
  }
}
