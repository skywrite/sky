import {
  boundedRange,
  cellPage,
  cellWindow,
  formatRange,
  PAGE_CHARS,
  type CellDetails,
  type CellRequest,
} from '#lib/spreadsheets/inspection.ts'
import type { GoogleClient } from './client.ts'
import { getValues, SHEETS_API_URL, type ValueRenderOption } from './sheets.ts'

export interface ValuesRead {
  spreadsheetId: string
  range: string
  valueRenderOption?: ValueRenderOption
  offset?: number
}

// Bound provider responses and combine sparse blocks into one model result.
const BLOCK_CELLS = 10_000
const MAX_BLOCKS = 4

export async function readValuesPage(client: GoogleClient, input: ValuesRead) {
  const { spreadsheetId, range, valueRenderOption, offset = 0 } = input
  const bounds = boundedRange(range)
  const values: unknown[][] = []
  const page = (complete: boolean) => ({
    values,
    offset,
    complete,
    ...(!complete ? { next: { ...input, offset: offset + values.length } } : {}),
  })
  if (!Number.isSafeInteger(offset) || offset < 0 || (bounds && bounds.s.r + offset > bounds.e.r))
    throw new Error('Invalid row offset. Use the returned next input.')
  let chars = 0
  for (let block = 0; block < MAX_BLOCKS; block++) {
    let target = range
    let blockRows = 0
    let more = false
    if (bounds) {
      const { sheet, s, e } = bounds
      const start = s.r + offset + values.length
      blockRows = Math.max(1, Math.floor(BLOCK_CELLS / (e.c - s.c + 1)))
      more = start + blockRows <= e.r
      if (more || start !== s.r)
        target = formatRange({ sheet, s: { r: start, c: s.c }, e: { r: Math.min(e.r, start + blockRows - 1), c: e.c } })
    }
    const rows = await getValues(client, spreadsheetId, target, valueRenderOption)
    // Let Google resolve named ranges and whole columns before applying an offset.
    const skip = bounds ? 0 : offset
    if (skip > rows.length) throw new Error('Range is shorter than expected. Start again without offset.')
    // The API omits trailing blanks. Preserve their positions between blocks.
    for (let i = skip; i < (more ? blockRows : rows.length); i++) {
      const row = rows[i] ?? []
      chars += JSON.stringify(row).length + 1
      if (chars > PAGE_CHARS && values.length) return page(false)
      values.push(row)
    }
    if (!more) return page(true)
  }
  return page(false)
}

interface ExtendedValue {
  formulaValue?: string
  numberValue?: number
  boolValue?: boolean
  stringValue?: string
  errorValue?: { type: string; message?: string }
}

interface CellData {
  userEnteredValue?: ExtendedValue
  effectiveValue?: ExtendedValue
  formattedValue?: string
  effectiveFormat?: { numberFormat?: { pattern?: string } }
  note?: string
  dataValidation?: unknown
}

interface GridSheet {
  properties: { title: string }
  data?: {
    startRow?: number
    startColumn?: number
    rowData?: { values?: CellData[] }[]
  }[]
}

const FIELDS =
  'sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(pattern)),note,dataValidation))))'

function details(cell: CellData): CellDetails | undefined {
  const { userEnteredValue: input, effectiveValue: result, formattedValue: displayed, note, dataValidation } = cell
  if (!input && !result && displayed === undefined && !note && !dataValidation) return
  const effective = result ?? input
  const error = effective?.errorValue
  // Spill and pivot output can have a calculated value but no literal or formula of its own.
  return {
    kind: input?.formulaValue ? 'formula' : input ? 'literal' : result ? 'derived' : 'blank',
    formula: input?.formulaValue,
    value: effective?.numberValue ?? effective?.boolValue ?? effective?.stringValue,
    displayed,
    error: error && [error.type, error.message].filter(Boolean).join(' — '),
    numberFormat: cell.effectiveFormat?.numberFormat?.pattern,
    note,
    validation: dataValidation,
  }
}

export interface SheetInspection extends CellRequest {
  spreadsheetId: string
}

export async function inspectCells(client: GoogleClient, request: SheetInspection) {
  const window = cellWindow(request)
  const url = new URL(SHEETS_API_URL + '/' + encodeURIComponent(request.spreadsheetId))
  url.searchParams.set('fields', FIELDS)
  for (const range of window.windows) url.searchParams.append('ranges', formatRange(range))
  const result = await client.getJson<{ sheets?: GridSheet[] }>(url.toString())
  // Google groups ranges by tab. Grid origins, not response order or the
  // number of returned values, determine the address of each populated cell.
  const grids = new Map(result.sheets?.map((sheet) => [sheet.properties.title.toLowerCase(), sheet]))
  for (const range of window.windows) {
    const sheet = grids.get(range.sheet.toLowerCase())
    if (!sheet?.data?.length)
      throw new Error('Google returned no grid for ' + formatRange(range) + '. Check the tab and retry.')
    range.sheet = sheet.properties.title
  }
  return cellPage(request, window, (sheet, row, column) => {
    for (const grid of grids.get(sheet.toLowerCase())!.data!) {
      const cell = grid.rowData?.[row - (grid.startRow ?? 0)]?.values?.[column - (grid.startColumn ?? 0)]
      if (cell) return details(cell)
    }
    return undefined
  })
}
