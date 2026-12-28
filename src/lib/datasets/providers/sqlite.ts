import { Database } from 'bun:sqlite'
import { stat } from 'node:fs/promises'
import { hash } from '#lib/outbox/files.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { Column, Row, Values } from '../protocol.ts'
import { DatasetError, stale } from '../query.ts'
import { typed, type Source, type Undo } from './source.ts'

const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"'
const field = (c: Column) => quote(c.name) + (c.type === 'number' ? ' REAL' : ' TEXT')

export function initializeSqlite(file: string, columns: Column[]) {
  const db = new Database(file, { create: true })
  try {
    db.run('CREATE TABLE records (' + columns.map(field).join(',') + ')')
  } finally {
    db.close()
  }
}
function table(db: Database, columns: Column[]) {
  db.run('PRAGMA trusted_schema=OFF')
  const fields = db.query('PRAGMA table_info(records)').all() as { name: string }[]
  if (
    JSON.stringify(fields.map((c) => c.name)) !== JSON.stringify(columns.map((c) => c.name)) ||
    db.query("SELECT name FROM sqlite_schema WHERE type='trigger' OR (name='records' AND type!='table')").get()
  )
    throw new DatasetError('The records table changed. Check the SQLite schema before continuing.', 409)
  const values = db.query('SELECT rowid,* FROM records ORDER BY rowid').values() as (string | number | null)[][]
  const rows: Row[] = values.map(([id, ...cells]) => ({
    key: String(id),
    values: Object.fromEntries(columns.map((c, i) => [c.name, typed(c, cells[i])])),
  }))
  return { rows, revision: hash(JSON.stringify([columns, rows])) }
}

export async function openSqlite(file: string, columns: Column[]): Promise<Source> {
  const db = new Database(file, { readonly: true })
  const snapshot = (() => {
    try {
      return table(db, columns)
    } finally {
      db.close()
    }
  })()
  function write<T>(run: (writer: Database) => T) {
    const writer = new Database(file, { readwrite: true, create: false })
    try {
      return writer
        .transaction(() => {
          if (table(writer, columns).revision !== snapshot.revision) throw stale()
          return run(writer)
        })
        .immediate()
    } finally {
      writer.close()
    }
  }
  const params = (values: Values) => columns.map((c) => values[c.name])
  const insert = (writer: Database, values: Values, key?: string) =>
    writer.run(
      'INSERT INTO records(rowid,' +
        columns.map((c) => quote(c.name)).join(',') +
        ') VALUES (?, ' +
        columns.map(() => '?').join(',') +
        ')',
      [key ?? null, ...params(values)],
    )
  const update = (writer: Database, key: string, values: Values) =>
    writer.run('UPDATE records SET ' + columns.map((c) => quote(c.name) + '=?').join(',') + ' WHERE rowid=?', [
      ...params(values),
      key,
    ])
  return {
    ...snapshot,
    columns,
    warnings: [],
    updated: Instant.fromEpochMilliseconds(Math.trunc((await stat(file)).mtimeMs)).toString(),
    async apply(change) {
      return write((writer) => {
        let undo: Undo
        if (change.op === 'append') {
          undo = { kind: 'sqlite', key: String(insert(writer, change.values).lastInsertRowid) }
        } else if (change.op === 'schema') {
          writer.run('ALTER TABLE records ADD COLUMN ' + field(change.column))
          undo = { kind: 'sqlite', added: change.column.name }
        } else {
          if (change.op === 'update') update(writer, change.row.key, change.values)
          else writer.run('DELETE FROM records WHERE rowid=?', [change.row.key])
          undo = { kind: 'sqlite', row: change.row, ...(change.op === 'update' && { key: change.row.key }) }
        }
        const after = table(writer, change.op === 'schema' ? [...columns, change.column] : columns)
        return { undo, revision: after.revision }
      })
    },
    async restore(undo) {
      if (undo.kind !== 'sqlite') throw stale()
      write((writer) => {
        if (undo.added) writer.run('ALTER TABLE records DROP COLUMN ' + quote(undo.added))
        else if (undo.row && undo.key) update(writer, undo.key, undo.row.values)
        else if (undo.row) insert(writer, undo.row.values, undo.row.key)
        else if (undo.key) writer.run('DELETE FROM records WHERE rowid=?', [undo.key])
        else throw stale()
      })
    },
  }
}
