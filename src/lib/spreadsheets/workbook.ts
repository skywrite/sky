import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { SaxesParser } from 'saxes'
import { read, utils, type CellObject, type Range, type WorkBook } from 'xlsx'
import { cellPage, cellWindow, type CellDetails, type CellRequest } from './inspection.ts'

// SheetJS bookFiles exposes the original parts. Look up each worksheet by
// relationship, since its file number need not match its position in the book.
interface WorkbookParts extends WorkBook {
  files?: Record<string, { content: Uint8Array }>
}

interface Rule {
  type: string
  operator?: string
  formula1?: string
  formula2?: string
}

function parser() {
  const xml = new SaxesParser()
  xml.on('doctype', () => {
    throw new Error('Unexpected document type in spreadsheet XML.')
  })
  return xml
}

function sheetFiles(book: WorkbookParts) {
  const relations = book.files?.['xl/_rels/workbook.xml.rels']?.content
  if (!relations) throw new Error('No XLSX worksheet index. Check the file format or export a new .xlsx copy.')
  const paths = new Map<string, string>()
  const xml = parser()
  xml.on('opentag', ({ name, attributes }) => {
    if (name.split(':').pop() === 'Relationship' && attributes.TargetMode !== 'External')
      paths.set(attributes.Id, posix.resolve('/xl', attributes.Target).slice(1))
  })
  xml.write(new TextDecoder().decode(relations)).close()
  return (index: number) => {
    const sheet = book.Workbook?.Sheets?.[index] as { id?: string } | undefined
    const file = paths.get(sheet?.id ?? '')
    const bytes = file && book.files?.[file]?.content
    if (!bytes) throw new Error('Cannot verify the stored cells for tab "' + book.SheetNames[index] + '".')
    return bytes
  }
}

// SheetJS substitutes zero for some formulas with no cached <v> and does
// not expose dropdowns. Recover both distinctions from the same worksheet.
function sheetMetadata(bytes: Uint8Array) {
  const uncached = new Set<string>()
  const rules: { bounds: Range; rule: Rule }[] = []
  let address = ''
  let hasFormula = false
  let hasValue = false
  let rule: Rule | undefined
  let areas = ''
  let capture = ''
  let text = ''
  const xml = parser()
  xml.on('opentag', ({ name, attributes }) => {
    const tag = name.split(':').pop()
    if (tag === 'c') {
      address = attributes.r
      hasFormula = false
      hasValue = false
    } else if (tag === 'f' && address) hasFormula = true
    else if (tag === 'dataValidation') {
      rule = { type: attributes.type ?? 'none', operator: attributes.operator }
      areas = attributes.sqref ?? ''
    } else if (tag === 'v' || tag === 'formula1' || tag === 'formula2' || tag === 'sqref') {
      capture = tag
      text = ''
    }
  })
  const append = (value: string) => {
    if (capture) text += value
  }
  xml.on('text', append)
  xml.on('cdata', append)
  xml.on('closetag', ({ name }) => {
    const tag = name.split(':').pop()
    if (tag === 'c') {
      if (hasFormula && !hasValue) uncached.add(address)
      address = ''
    } else if (tag === 'dataValidation' && rule) {
      for (const area of areas.trim().split(/\s+/)) {
        if (area) rules.push({ bounds: utils.decode_range(area.replaceAll('$', '')), rule })
      }
      rule = undefined
    } else if (tag === capture) {
      if (tag === 'v') hasValue = text.length > 0
      else if (tag === 'sqref') areas = text
      else if (rule && (tag === 'formula1' || tag === 'formula2')) rule[tag] = text
      capture = ''
    }
  })
  xml.write(new TextDecoder().decode(bytes)).close()
  return { uncached, rules }
}

function details(cell: CellObject | undefined, uncached: boolean, validation?: Rule): CellDetails | undefined {
  const note = cell?.c?.map((comment) => comment.t).join('\n')
  const formula = cell?.f ? '=' + cell.f : undefined
  const value = uncached || cell?.t === 'e' || cell?.t === 'z' ? undefined : cell?.v
  const populated = value !== undefined || cell?.t === 'e'
  if (!formula && !populated && !note && !validation && !cell?.F) return
  return {
    kind: formula ? 'formula' : cell?.F ? 'derived' : populated ? 'literal' : 'blank',
    formula,
    value: typeof value === 'object' ? undefined : value,
    displayed: uncached ? undefined : cell?.w,
    error: !uncached && cell?.t === 'e' ? (cell.w ?? 'Spreadsheet error') : undefined,
    numberFormat: cell?.z?.toString(),
    note,
    validation,
  }
}

function openWorkbook(data: Uint8Array) {
  const book: WorkbookParts = read(data, {
    bookFiles: true,
    cellFormula: true,
    cellNF: true,
    cellHTML: false,
    sheetStubs: true,
    xlfn: true,
  })
  return { book, partFor: sheetFiles(book) }
}

/** A text preview must never turn a missing cached result into a zero. */
export function workbookForPreview(data: Uint8Array) {
  const { book, partFor } = openWorkbook(data)
  for (const [index, title] of book.SheetNames.entries()) {
    const { uncached } = sheetMetadata(partFor(index))
    for (const address of uncached) {
      const cell = book.Sheets[title]?.[address]
      if (cell?.f) {
        cell.t = 's'
        cell.v = '[no stored result] =' + cell.f
        delete cell.w
      }
    }
  }
  return book
}

export async function inspectWorkbook(path: string, request?: CellRequest) {
  const { book, partFor } = openWorkbook(await readFile(path))
  const sheets = book.SheetNames.map((title, index) => ({
    title,
    hidden: Boolean(book.Workbook?.Sheets?.[index]?.Hidden),
    range: book.Sheets[title]?.['!ref'],
  }))
  const source = 'XLSX export. Formula results are stored values, never recalculated. A missing result is unknown.'
  if (!request) return { source, sheets }
  const window = cellWindow(request)
  const metadata = new Map<string, ReturnType<typeof sheetMetadata>>()
  for (const range of window.windows) {
    const index = book.SheetNames.findIndex((name) => name.toLowerCase() === range.sheet.toLowerCase())
    if (index === -1 || !book.Sheets[book.SheetNames[index]])
      throw new Error('Cannot read tab "' + range.sheet + '". Omit ranges to list the available tabs.')
    range.sheet = book.SheetNames[index]
    if (!metadata.has(range.sheet)) metadata.set(range.sheet, sheetMetadata(partFor(index)))
  }
  const page = cellPage(request, window, (sheet, r, c) => {
    const { uncached, rules } = metadata.get(sheet)!
    const address = utils.encode_cell({ r, c })
    const validation = rules.find(({ bounds: { s, e } }) => r >= s.r && c >= s.c && r <= e.r && c <= e.c)
    return details(book.Sheets[sheet][address], uncached.has(address), validation?.rule)
  })
  return { source, ...page }
}
