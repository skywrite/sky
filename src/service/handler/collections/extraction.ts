import type { Extract, Passage } from './types.ts'

export const supported = /\.(?:pdf|docx|xlsx?|csv|txt|md|vtt|srt)$/i
const noText = 'No readable text. Check the original or replace it with a searchable copy.'
export function sections(text: string): Passage[] {
  return text
    .split(/(?=^#{1,6} +\S)/m)
    .filter((t) => t.trim())
    .map((text, i) => ({
      label:
        text
          .match(/^#{1,6} +(.+)/)?.[1]
          ?.trim()
          .slice(0, 120) || 'Section ' + (i + 1),
      text,
    }))
}
async function pdfPages(bytes: Buffer) {
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(Uint8Array.from(bytes))
  const pages: Passage[] = []
  try {
    let length = 0
    for (let n = 1; n <= pdf.numPages; n++) {
      const label = 'Page ' + n
      if (n > 1500 || length > 8_000_000) {
        pages.push({
          label,
          text: '',
          issue: 'Pages ' + n + '–' + pdf.numPages + ' omitted. Split this file and reprocess it.',
        })
        break
      }
      try {
        const { text } = await extractText(pdf, { pages: [n], mergePages: true })
        length += text.length
        pages.push({ label, text, ...(!text.trim() && { issue: noText }) })
      } catch {
        pages.push({ label, text: '', issue: noText })
      }
    }
    return pages
  } finally {
    await pdf.loadingTask.destroy()
  }
}

async function sheets(bytes: Buffer, name: string) {
  const { read, utils } = await import('xlsx')
  const book = /\.xlsx$/i.test(name)
    ? (await import('#lib/spreadsheets/workbook.ts')).workbookForPreview(bytes)
    : read(bytes, { cellNF: true, cellHTML: false, raw: true })
  const result: Passage[] = []
  for (const [index, title] of book.SheetNames.entries()) {
    const sheet = book.Sheets[title]
    const label = title + (book.Workbook?.Sheets?.[index]?.Hidden ? ' (hidden)' : '')
    if (!sheet) {
      result.push({ label, text: '', issue: 'Worksheet unavailable.' })
      continue
    }
    const cells = Object.keys(sheet)
      .filter((k) => /^[A-Z]+\d+$/.test(k))
      .map((k) => ({ key: k, ...utils.decode_cell(k) }))
      .sort((a, b) => a.r - b.r || a.c - b.c)
    if (!cells.length) result.push({ label, text: 'Empty sheet' })
    let start = 0
    while (start < cells.length) {
      const group = cells.slice(start, start + 100)
      const range = utils.encode_range({
        s: { r: group[0].r, c: Math.min(...group.map((c) => c.c)) },
        e: { r: group[group.length - 1].r, c: Math.max(...group.map((c) => c.c)) },
      })
      let issue: string | undefined
      const lines = group.flatMap(({ key }) => {
        const cell = sheet[key]
        if (cell.t === 'z') return []
        const display = cell.w ?? utils.format_cell(cell)
        if (cell.t === 'e' || (cell.f && (!display || display.includes('[no stored result]'))))
          issue = 'Some cells have errors or lack stored results. Check the original.'
        return [key + ' ' + display + (cell.f ? ' (=' + cell.f + ')' : '')]
      })
      result.push({ label: label + '!' + range, text: lines.join('\n'), issue })
      start += group.length
    }
  }
  return result
}

export function transcriptParts(text: string): Passage[] {
  const blocks = text.split(/\r?\n\s*\r?\n/)
  if (!blocks.some((t) => t.includes('-->'))) return sections(text)
  return blocks
    .filter((t) => t.trim() && t.trim() !== 'WEBVTT')
    .map((text, i) => ({
      label: text.match(/([\d:.,]+)\s+-->/)?.[1] ?? 'Cue ' + (i + 1),
      text,
    }))
}
export async function extract(name: string, bytes: Buffer): Promise<Extract> {
  let parts: Passage[] = []
  try {
    if (/\.(docx|xlsx)$/i.test(name)) {
      const { unzipSync } = await import('fflate')
      let size = 0,
        entries = 0
      unzipSync(bytes, {
        filter(entry) {
          size += entry.originalSize
          if (++entries > 10000 || size > 64 * 1024 * 1024) throw new Error('Office archive too large')
          return false
        },
      })
    }
    if (/\.pdf$/i.test(name)) parts = await pdfPages(bytes)
    else if (/\.(xlsx?|csv)$/i.test(name)) parts = await sheets(bytes, name)
    else if (/\.docx$/i.test(name)) {
      const { wordText } = await import('../agents/document.ts')
      const paragraphs = (await wordText(bytes)).split('\n').filter((t) => t.trim())
      parts = paragraphs.map((text, i) => ({ label: 'Paragraph ' + (i + 1), text }))
      // DOCX layout is renderer-dependent. A main-story extraction cannot certify other parts.
      if (parts.length)
        parts.push({
          label: 'Other Word content',
          text: '',
          issue: 'Main text only. Check images, headers, notes and comments in the original.',
        })
    } else if (supported.test(name)) parts = transcriptParts(new TextDecoder('utf8', { fatal: true }).decode(bytes))
  } catch {
    parts = []
  }
  if (!parts.length) parts = [{ label: name, text: '', issue: noText }]
  return { name, parts, text: parts.map((p) => p.label + '\n' + p.text).join('\n\n') }
}
