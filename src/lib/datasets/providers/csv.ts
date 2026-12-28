import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { atomicWrite, hash } from '#lib/outbox/files.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { columnsSchema, type Column } from '../protocol.ts'
import { DatasetError, stale } from '../query.ts'
import { typed, type Source } from './source.ts'

export function encode(fields: (string | number | null)[]) {
  return fields.map((v) => (v === null ? '' : '"' + String(v).replaceAll('"', '""') + '"')).join(',')
}

// Preserve physical spans. A quoted field may contain a comma, a newline or doubled quotes.
export function parseTable(text: string) {
  const records: { cells: string[]; at: number; end: number; next: number }[] = []
  let at = text.startsWith('\uFEFF') ? 1 : 0
  let i = at
  while (i < text.length) {
    const cells: string[] = []
    for (;;) {
      let value = ''
      // Several notebook exporters use comma + space before a quoted field.
      let quote = i
      while (text[quote] === ' ' || text[quote] === '\t') quote++
      if (text[quote] === '"') {
        i = quote + 1
        for (;;) {
          const end = text.indexOf('"', i)
          if (end < 0) throw new DatasetError('Close the quoted field in CSV row ' + (records.length + 1) + '.')
          value += text.slice(i, end)
          i = end + 1
          if (text[i] !== '"') break
          value += '"'
          i++
        }
        while (text[i] === ' ' || text[i] === '\t') i++
        if (i < text.length && !',\r\n'.includes(text[i]))
          throw new DatasetError('Unexpected text after a quoted field in CSV row ' + (records.length + 1) + '.')
      } else {
        const begin = i
        while (i < text.length && !',\r\n'.includes(text[i])) i++
        value = text.slice(begin, i)
        if (value.includes('"')) throw new DatasetError('Check the quotes in CSV row ' + (records.length + 1) + '.')
      }
      cells.push(value)
      if (text[i] !== ',') break
      i++
    }
    const end = i
    if (text[i] === '\r') i++
    if (text[i] === '\n') i++
    if (end !== at) records.push({ cells, at, end, next: i })
    at = i
  }
  const header = records.shift()
  if (!header) throw new DatasetError('The CSV needs a header with a name for each column.')
  if (records.some((r) => r.cells.length !== header.cells.length))
    throw new DatasetError('CSV rows have different widths. Check the header and quoted values.')
  return { header, records }
}

export function inferCsv(text: string): Column[] {
  const { header, records } = parseTable(text)
  return columnsSchema.parse(
    header.cells.map((name, i) => {
      const values = records.map((r) => r.cells[i].trim()).filter(Boolean)
      const type =
        values.length &&
        values.every(
          (v) =>
            /^-?(?:0|[1-9]\d*)(\.\d+)?$/.test(v) &&
            Number.isFinite(Number(v)) &&
            Math.abs(Number(v)) <= Number.MAX_SAFE_INTEGER,
        )
          ? 'number'
          : values.length && values.every((v) => z.iso.date().safeParse(v).success)
            ? 'date'
            : 'text'
      return { name, type }
    }),
  )
}

export async function readCsv(file: string) {
  const data = await readFile(file)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch {
    throw new DatasetError('Save this file as UTF-8 CSV and retry.')
  }
}

export async function openCsv(file: string, columns: Column[]): Promise<Source> {
  const raw = await readCsv(file)
  const { header, records } = parseTable(raw)
  if (JSON.stringify(header.cells.map((s) => s.trim())) !== JSON.stringify(columns.map((c) => c.name)))
    throw new DatasetError('The CSV header has changed. Check the source before editing this dataset.', 409)
  const newline = raw.includes('\r\n') ? '\r\n' : raw.includes('\r') ? '\r' : '\n'
  const rows = records.map(({ cells }, index) => ({
    key: String(index + 1),
    values: Object.fromEntries(
      columns.map((c, i) => [c.name, typed(c, c.type === 'text' ? cells[i] : cells[i].trim())]),
    ),
  }))
  async function replace(next: string) {
    if ((await readCsv(file)) !== raw) throw stale()
    await atomicWrite(file, next, { sync: true })
  }
  return {
    columns,
    rows,
    revision: hash(raw),
    updated: Instant.fromEpochMilliseconds(Math.trunc((await stat(file)).mtimeMs)).toString(),
    warnings: [],
    async apply(change) {
      let next: string
      if (change.op === 'schema') {
        let start = 0
        const parts: string[] = []
        for (const record of [header, ...records]) {
          parts.push(raw.slice(start, record.end), ',', record === header ? encode([change.column.name]) : '')
          start = record.end
        }
        next = parts.join('') + raw.slice(start)
      } else {
        const line = change.op === 'delete' ? '' : encode(columns.map((c) => change.values[c.name]))
        if (change.op === 'append') next = raw + (/[\n\r]$/.test(raw) ? '' : newline) + line + newline
        else {
          const record = records[Number(change.row.key) - 1]
          next = raw.slice(0, record.at) + line + raw.slice(change.op === 'delete' ? record.next : record.end)
        }
      }
      await replace(next)
      return { undo: { kind: 'csv', before: raw }, revision: hash(next) }
    },
    async restore(undo) {
      if (undo.kind !== 'csv') throw stale()
      await replace(undo.before)
    },
  }
}
