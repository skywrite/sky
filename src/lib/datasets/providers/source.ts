import { lstat, mkdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { missing } from '#lib/jobs/files.ts'
import { columnsSchema, type Column, type DatasetInfo, type Mutation, type Row, type Values } from '../protocol.ts'
import { DatasetError, stale } from '../query.ts'

export type Definition = Pick<DatasetInfo, 'id' | 'name' | 'description' | 'provider' | 'storage'> & {
  locator: string
  columns: Column[]
}
export type Roots = { DIR_BASE: string; DIR_USER_DATA: string }
export type Change =
  | { op: 'append'; values: Values }
  | { op: 'update'; row: Row; values: Values }
  | { op: 'delete'; row: Row }
  | { op: 'schema'; column: Column }
export type Undo =
  | { kind: 'csv'; before: string }
  | { kind: 'tracking'; receipt: string }
  | { kind: 'sqlite'; key?: string; row?: Row; added?: string }
export interface Source {
  rows: Row[]
  columns: Column[]
  revision: string
  warnings: string[]
  updated?: string
  apply: (change: Change) => Promise<{ undo: Undo; revision: string }>
  restore: (undo: Undo) => Promise<void>
}

// Dataset paths come only from the host. Never follow a link outside a managed root.
export async function safeFile(root: string, rel: string, create = false) {
  const parts = rel.split('/')
  if (isAbsolute(rel) || rel.includes('\\') || parts.some((p) => !p || p.startsWith('.') || p.includes('\0')))
    throw new DatasetError('Choose a file inside the data directory.')
  const file = join(root, ...parts)
  if (relative(root, file).startsWith('..' + sep)) throw new DatasetError('Invalid dataset location.')
  let cursor = root
  for (const [i, part] of parts.entries()) {
    cursor = join(cursor, part)
    const last = i === parts.length - 1
    let info = await lstat(cursor).catch((e) => {
      if (!missing(e)) throw e
      return undefined
    })
    if (!info && create) {
      if (last) return file
      await mkdir(cursor, { recursive: true, mode: 0o700 })
      info = await lstat(cursor)
    }
    if (!info) throw new DatasetError('The source is missing. Restore the file and refresh Datasets.', 404)
    if (last ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
      throw new DatasetError('Choose a regular file without symbolic or hard links.')
  }
  return file
}

export function typed(col: Column, raw: Values[string]): Values[string] {
  if (raw === null || raw === undefined || raw === '') return null
  if (col.type === 'number') {
    if (
      (typeof raw === 'number' || /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) &&
      Number.isFinite(Number(raw)) &&
      (!Number.isInteger(Number(raw)) || Number.isSafeInteger(Number(raw)))
    )
      return Number(raw)
    throw new DatasetError('Enter a valid number for “' + col.name + '”.')
  }
  if (col.type === 'date' && !z.iso.date().safeParse(raw).success)
    throw new DatasetError('Use YYYY-MM-DD for “' + col.name + '”.')
  return String(raw)
}
export function prepare(source: Source, input: Mutation): Change {
  if (input.revision !== source.revision) throw stale()
  if (source.warnings.length) throw new DatasetError('Resolve the source warnings before changing any records.')
  if (input.op === 'schema') {
    columnsSchema.parse([...source.columns, input.column])
    return { op: 'schema', column: input.column }
  }
  const row = 'key' in input ? source.rows.find((r) => r.key === input.key) : undefined
  if (input.op === 'delete') {
    if (!row) throw stale()
    return { op: 'delete', row }
  }
  if (input.op === 'update' && !row) throw stale()
  if (!Object.keys(input.values).length) throw new DatasetError('Supply at least one column to save.')
  for (const key of Object.keys(input.values))
    if (!source.columns.some((c) => c.name === key))
      throw new DatasetError('Unknown column “' + key + '”. Check the schema.')
  const merged = { ...row?.values, ...input.values }
  const values = Object.fromEntries(
    source.columns.map((c) => [c.name, typed(c, Object.hasOwn(merged, c.name) ? merged[c.name] : null)]),
  )
  if (Object.values(values).every((v) => v === null)) throw new DatasetError('Enter at least one value before saving.')
  return row ? { op: 'update', row, values } : { op: 'append', values }
}
