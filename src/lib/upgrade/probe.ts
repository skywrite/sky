import * as path from 'node:path'
import { DIR_BASE } from '#config'
import { writeJson } from '#lib/jobs/files.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import DocumentStore from '#shared/models/Store/DocumentStore/mod.ts'
import { markdown, notebookPaths, type Edit } from './notebook.ts'
import { digest } from './state.ts'

export interface ReadRecord {
  name: string
  parsed: string
  indexed: boolean
  typed: boolean
  problems: number
  relationships: (string | null)[]
}

export function parsedRecord(doc: Document) {
  return digest(JSON.stringify([doc.yaml, doc.markdown, !!doc.yamlError]))
}

interface Collection {
  findByPath(file: string): unknown
  warnings: { path: string }[]
  errors: { path: string }[]
}

/** Inspect the stores the build actually registered. A file can fall through to
 * the generic document viewer while disappearing from its owning feature. */
export async function readNotebook(root: string, store: MarkdownStore) {
  const records: ReadRecord[] = []
  const collections = Object.values(store).filter(
    (value: unknown): value is Collection =>
      !!value && typeof value === 'object' && 'findByPath' in value && typeof value.findByPath === 'function',
  )
  const problems = new Map<string, number>()
  for (const reader of collections) {
    for (const item of [...reader.errors, ...reader.warnings])
      problems.set(item.path, 1 + (problems.get(item.path) ?? 0))
  }
  for (const name of await notebookPaths(root)) {
    if (!/\.md$/i.test(name)) continue
    const absolute = path.join(root, name)
    const doc = Document.fromMarkdown(await markdown(absolute))
    const relationships = store
      .resolveAll(doc.rel, { sourceFilePath: absolute })
      .map((ref) => ('path' in ref && ref.path ? path.relative(root, ref.path) : null))
    const readers = collections.filter((reader) => reader.findByPath(absolute))
    records.push({
      name,
      parsed: parsedRecord(doc),
      indexed: readers.length > 0,
      typed: readers.some((reader) => !(reader instanceof DocumentStore)),
      problems: problems.get(absolute) ?? 0,
      relationships,
    })
  }
  return records
}

export async function verifyRecords(root: string, original: ReadRecord[], candidate: ReadRecord[], edits: Edit[]) {
  const moves = new Map<string, string>()
  const deleted = new Set<string>()
  const created = new Set<string>()
  const modified = new Set<string>()
  for (const edit of edits) {
    if (edit.from !== null && edit.to !== null) {
      moves.set(edit.from, edit.to)
      if (edit.before !== edit.after) modified.add(edit.to)
    } else if (edit.from !== null && edit.to === null) {
      deleted.add(edit.from)
    } else if (edit.from === null && edit.to !== null && /\.md$/i.test(edit.to)) {
      created.add(edit.to)
    }
  }
  const current = new Map(candidate.map((item) => [item.name, item]))
  const expectedCount = original.filter((old) => !deleted.has(old.name)).length + created.size
  if (candidate.length !== expectedCount || current.size !== candidate.length)
    throw new Error('The candidate changed the record count.')
  for (const old of original) {
    if (deleted.has(old.name)) continue
    const name = moves.get(old.name) ?? old.name
    const record = current.get(name)
    if (!record || (old.indexed && !record.indexed)) throw new Error(`The candidate lost the record ${name}.`)
    if (old.typed && !record.typed)
      throw new Error(`The candidate no longer recognizes ${name} as a collection record. Review its destination.`)
    if (!Number.isSafeInteger(record.problems) || record.problems > old.problems)
      throw new Error(`The candidate reported new problems reading ${name}. Review its fields before upgrading.`)
    const expected = parsedRecord(Document.fromMarkdown(await markdown(path.join(root, name))))
    if (record.parsed !== expected) throw new Error(`The candidate reads different content from ${name}.`)
    if (
      !modified.has(name) &&
      (old.relationships.length !== record.relationships.length ||
        old.relationships.some(
          (previous, i) =>
            previous && !deleted.has(previous) && (moves.get(previous) ?? previous) !== record.relationships[i],
        ))
    ) {
      throw new Error(`A relationship in ${name} no longer resolves to the same record.`)
    }
  }
  for (const name of created) {
    const record = current.get(name)
    if (!record || !record.indexed) throw new Error(`The candidate did not index the migrated record ${name}.`)
    if (!Number.isSafeInteger(record.problems) || record.problems > 0)
      throw new Error(`The candidate reported problems reading ${name}. Review its fields before upgrading.`)
    const expected = parsedRecord(Document.fromMarkdown(await markdown(path.join(root, name))))
    if (record.parsed !== expected) throw new Error(`The candidate reads different content from ${name}.`)
  }
}

if (import.meta.main) {
  const file = process.argv[2]
  if (!file) throw new Error('Missing verification report path.')
  await writeJson(file, await readNotebook(DIR_BASE, await MarkdownStore.buildFromAll()))
}
