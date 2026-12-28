import type { Column, ReadAction, Row, Values, ViewQuery } from './protocol.ts'
import { DATASET_PAGE_BYTES, viewQuery } from './protocol.ts'

export class DatasetError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 413 = 400,
  ) {
    super(message)
  }
}
export const stale = () =>
  new DatasetError('This dataset changed. Reload it and review the current values before trying again.', 409)
const badSql = () =>
  new DatasetError(
    'Use SELECT columns or one aggregate FROM records, with optional WHERE, GROUP BY or ORDER BY. Use the limit and offset fields for pages.',
  )

// Translate a deliberately small SELECT grammar into the same typed operations as the tools.
// No SQL supplied by an agent or a view reaches a database connection.
export function parseSelect({ sql, op: _, ...page }: Extract<ReadAction, { op: 'sql' }>): ViewQuery {
  const parts =
    sql
      .trim()
      .replace(/;$/, '')
      .match(/"(?:[^"]|"")*"|'(?:[^']|'')*'|[a-zA-Z_][\w]*|-?\d+(?:\.\d+)?|!=|<>|>=|<=|\S/g) ?? []
  let at = 0
  const take = (word: string) => parts[at]?.toLowerCase() === word && Boolean(++at)
  function need(word: string) {
    if (!take(word)) throw badSql()
  }
  function field() {
    const token = parts[at++] ?? ''
    if (/^"[^]*"$/.test(token)) return token.slice(1, -1).replaceAll('""', '"')
    if (!/^[a-zA-Z_]\w*$/.test(token)) throw badSql()
    return token
  }
  need('select')
  const names: string[] = []
  let fn: string | undefined, column: string | undefined
  if (!take('*')) {
    do {
      const name = field()
      if (take('(')) {
        fn = name.toLowerCase()
        column = take('*') ? undefined : field()
        need(')')
        break
      }
      names.push(name)
    } while (take(','))
  }
  need('from')
  need('records')
  const filters: { column: string; op: string; value: string | number }[] = []
  if (take('where'))
    do {
      const key = field()
      const op = new Map([
        ['=', 'eq'],
        ['!=', 'ne'],
        ['<>', 'ne'],
        ['<', 'lt'],
        ['<=', 'lte'],
        ['>', 'gt'],
        ['>=', 'gte'],
      ]).get(parts[at++])
      const token = parts[at++] ?? ''
      const value =
        token.startsWith("'") && token.endsWith("'") && token.length > 1
          ? token.slice(1, -1).replaceAll("''", "'")
          : Number(token)
      if (!op || !token || (typeof value === 'number' && !Number.isFinite(value))) throw badSql()
      filters.push({ column: key, op, value })
    } while (take('and'))
  let groupBy, sort, descending
  if (fn && take('group')) {
    need('by')
    groupBy = field()
  }
  if (!fn && take('order')) {
    need('by')
    sort = field()
    descending = take('desc')
    if (!descending) take('asc')
  }
  if (at !== parts.length || (fn && (names.length > 1 || (names.length === 1 && names[0] !== groupBy)))) throw badSql()
  const result = viewQuery.safeParse(
    fn
      ? { ...page, op: 'aggregate', filters, fn, column, groupBy }
      : { ...page, op: 'query', filters, columns: names.length ? names : undefined, sort, descending },
  )
  if (!result.success) throw badSql()
  return result.data
}

type Cell = Values[string]
function compare(a: Cell, b: Cell) {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}
export function selectRows(columns: Column[], rows: Row[], input: ViewQuery) {
  const check = (name: string) => {
    const col = columns.find((c) => c.name === name)
    if (!col) throw new DatasetError('Unknown column “' + name + '”. Check the dataset schema.')
    return col
  }
  let selected = rows
  for (const { column, op, value } of input.filters ?? []) {
    const type = check(column).type
    if (value !== null && op !== 'contains' && (type === 'number') !== (typeof value === 'number'))
      throw new DatasetError('Use a ' + (type === 'number' ? 'number' : 'string') + ' to filter “' + column + '”.')
    selected = selected.filter(({ values }) => {
      const current = values[column] ?? null
      if (op === 'eq') return value === current
      if (op === 'ne') return value !== current
      if (value === null || current === null) return false
      if (op === 'contains') return String(current).toLowerCase().includes(String(value).toLowerCase())
      const order = compare(current, value)
      return op === 'lt' ? order < 0 : op === 'lte' ? order <= 0 : op === 'gt' ? order > 0 : order >= 0
    })
  }
  const offset = input.offset ?? 0,
    limit = input.limit ?? 50
  let result: Row[]
  if (input.op === 'aggregate') {
    const { fn, column, groupBy } = input
    if (groupBy) check(groupBy)
    const col = column && check(column)
    if (fn !== 'count' && !col) throw new DatasetError('Choose a column to aggregate.')
    if ((fn === 'sum' || fn === 'avg') && col && col.type !== 'number')
      throw new DatasetError('Choose a numeric column.')
    const groups = groupBy ? Map.groupBy(selected, (r) => r.values[groupBy] ?? null) : new Map([[null, selected]])
    result = [...groups]
      .sort(([a], [b]) => compare(a, b))
      .map(([group, records], i) => {
        const items = column ? records.map((r) => r.values[column]).filter((x) => x != null) : []
        let value: Cell = null
        if (fn === 'count') value = column ? items.length : records.length
        else if (items.length) {
          if (fn === 'avg' || fn === 'sum') {
            const sum = items.reduce<number>((a, b) => a + Number(b), 0)
            value = fn === 'avg' ? sum / items.length : sum
          } else value = items.reduce((a, b) => ((fn === 'min' ? a < b : a > b) ? a : b))
        }
        return { key: String(i), values: { ...(groupBy && { group }), value } }
      })
  } else {
    const { sort, descending, columns: projection } = input
    projection?.forEach(check)
    if (sort) {
      check(sort)
      selected = [...selected].sort((a, b) => (descending ? -1 : 1) * compare(a.values[sort], b.values[sort]))
    }
    result = selected
  }
  const slice = result.slice(offset, offset + limit)
  const output: Row[] = []
  let bytes = 0
  for (const row of slice) {
    const item =
      input.op === 'query' && input.columns
        ? { key: row.key, values: Object.fromEntries(input.columns.map((name) => [name, row.values[name] ?? null])) }
        : row
    bytes += Buffer.byteLength(JSON.stringify(item))
    if (bytes > DATASET_PAGE_BYTES) {
      if (!output.length) throw new DatasetError('This record is large. Select fewer columns.', 413)
      break
    }
    output.push(item)
  }
  return {
    matched: result.length,
    rows: output,
    ...(offset + output.length < result.length && { next: offset + output.length }),
  }
}
