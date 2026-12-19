import { utils, type Range } from 'xlsx'

export type CellValue = number | string | boolean

export interface CellDetails {
  kind: 'formula' | 'literal' | 'derived' | 'blank'
  formula?: string
  value?: CellValue
  displayed?: string
  error?: string
  numberFormat?: string
  note?: string
  validation?: unknown
}

export interface CellRequest {
  ranges: string[]
  offset?: number
}

export interface SheetRange extends Range {
  sheet: string
}

export const MAX_RANGES = 16
export const PAGE_CHARS = 60_000
const PAGE_CELLS = 2_000

export function qualified(sheet: string, address: string): string {
  return "'" + sheet.replaceAll("'", "''") + "'!" + address
}

function sheetName(token: string): string {
  return token.startsWith("'") ? token.slice(1, -1).replaceAll("''", "'") : token
}

export function boundedRange(text: string): SheetRange | undefined {
  const match = /^('(?:[^']|'')+'|[^'!]+)!(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?)$/i.exec(
    text.trim(),
  )
  if (!match) return
  const { s, e } = utils.decode_range(match[2].replaceAll('$', '').toUpperCase())
  if (s.c > e.c || s.r > e.r) throw new Error('Reversed range "' + text + '". Start at the top left.')
  return { sheet: sheetName(match[1]), s, e }
}

// A literal A1 reference is useful evidence. Quoted text, structured references,
// functions with digits and dynamic targets must not turn into invented edges.
export function formulaReferences(formula: string, sheet: string): string[] {
  const matches = formula.matchAll(
    /"(?:[^"]|"")*"|\[[^\]]*\](?:[\w.]+!)?[$\w:]*|(?<![\p{L}\p{N}_.!])(?:('(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?)(?![\p{L}\p{N}_.!]|\s*\()/giu,
  )
  const references = new Set<string>()
  for (const [, tab, address] of matches) {
    if (address && !tab?.includes('['))
      references.add(qualified(tab ? sheetName(tab) : sheet, address.replaceAll('$', '').toUpperCase()))
  }
  return [...references]
}

export function formatRange(range: SheetRange): string {
  return qualified(range.sheet, utils.encode_range(range))
}

function area(range: Range): number {
  return (range.e.c - range.s.c + 1) * (range.e.r - range.s.r + 1)
}

// One cursor counts positions, including blanks, in request order. Limit the
// rectangle sent to the provider before reading, even for very sparse sheets.
export function cellWindow({ ranges, offset = 0 }: CellRequest) {
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > MAX_RANGES)
    throw new Error('Pass between 1 and ' + MAX_RANGES + ' tab-qualified cell ranges.')
  const requested = ranges.map((range) => {
    const parsed = boundedRange(range)
    if (!parsed) throw new Error('Invalid range "' + range + '". Include the tab and both bounds, e.g. Budget!B2:E20.')
    return parsed
  })
  const total = requested.reduce((sum, range) => sum + area(range), 0)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= total)
    throw new Error('Invalid cell offset. Use the returned next input.')
  const windows: SheetRange[] = []
  let skip = offset
  let remaining = PAGE_CELLS
  for (const range of requested) {
    if (!remaining) break
    const size = area(range)
    if (skip >= size) {
      skip -= size
      continue
    }
    const { sheet, s, e } = range
    const width = e.c - s.c + 1
    while (skip < size && remaining > 0) {
      const r = s.r + Math.floor(skip / width)
      const c = s.c + (skip % width)
      const rows = c === s.c ? Math.min(e.r - r + 1, Math.floor(remaining / width)) : 0
      const end = rows ? { r: r + rows - 1, c: e.c } : { r, c: Math.min(e.c, c + remaining - 1) }
      const piece = { sheet, s: { r, c }, e: end }
      windows.push(piece)
      remaining -= area(piece)
      skip += area(piece)
    }
    skip = 0
  }
  return { windows, total, offset }
}

export function cellPage<T extends CellRequest>(
  request: T,
  { windows, total, offset }: ReturnType<typeof cellWindow>,
  lookup: (sheet: string, row: number, column: number) => CellDetails | undefined,
) {
  const cells: (CellDetails & { address: string; references?: string[] })[] = []
  let chars = 0
  let position = offset
  page: for (const { sheet, s, e } of windows) {
    for (let r = s.r; r <= e.r; r++) {
      for (let c = s.c; c <= e.c; c++) {
        const detail = lookup(sheet, r, c)
        if (detail) {
          const cell = {
            address: qualified(sheet, utils.encode_cell({ r, c })),
            ...detail,
            ...(detail.formula ? { references: formulaReferences(detail.formula, sheet) } : {}),
          }
          chars += JSON.stringify(cell).length
          if (chars > PAGE_CHARS && cells.length) break page
          cells.push(cell)
        }
        position++
      }
    }
  }
  return {
    cells,
    offset,
    checked: position - offset,
    total,
    complete: position === total,
    ...(position < total ? { next: { ...request, offset: position } } : {}),
  }
}
