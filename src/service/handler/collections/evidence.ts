import * as path from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import type { PinnedProjectSource } from '#lib/workstreams/types.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { CollectionError, hash, members, type Source } from './catalog.ts'
import { sections, transcriptParts } from './extraction.ts'
import { type CollectionStore, must } from './store.ts'
import type { Changes, Detail, Edition, Evidence, History, Links } from './types.ts'

export const now = () => ZonedDateTime.now('UTC').toString()
const issuesOf = (d: Detail) => [
  ...d.item.missing.map((name) => name + ' · File missing or unreadable'),
  ...(d.item.warnings ?? []),
  ...d.files.flatMap((f) => f.parts.flatMap((p) => (p.issue ? [f.name + ' · ' + p.label + ' · ' + p.issue] : []))),
]
function evidence(detail: Detail): Evidence {
  const issues = issuesOf(detail)
  const locations = [
    ...detail.sections.map((s) => s.label),
    ...detail.files.flatMap((f) => f.parts.map((p) => f.name + ' · ' + p.label)),
  ]
  if (!locations.length) issues.push('No readable text available.')
  return {
    sourceId: hash(detail.item.id),
    revision: detail.revision,
    item: detail.item,
    locations,
    inspected: detail.inspected,
    issues,
    coverage: issues.length ? 'partial' : 'available',
  }
}
function changes(previous: Edition | undefined, next: Edition): Changes {
  const before = new Map(previous?.sources.map((s) => [s.sourceId, s]))
  const after = new Map(next.sources.map((s) => [s.sourceId, s]))
  const result: Changes = { added: [], removed: [], changed: [] }
  for (const [key, s] of after) {
    const old = before.get(key)
    if (!old) result.added.push(s)
    else if (old.revision !== s.revision) result.changed.push({ before: old, after: s })
  }
  for (const [key, s] of before) if (!after.has(key)) result.removed.push(s)
  return result
}
type Archived = { detail: Detail; originals: { name: string; bytes: string }[] }
type Request = { id: string; revision?: string; reprocess?: boolean }
export function evidenceStore(store: CollectionStore, guest: () => unknown) {
  const root = path.join(store.options.data, 'state', 'collections', hash(path.resolve(store.options.base)), 'reviews')
  const keyFor = (id: string, revision: string) => path.join(root, 'sources', hash(id), hash(revision))
  const marks = async (key: string) => (await readJson<number[]>(key + '.read.json')) ?? []
  const saved = async (id: string, revision: string) =>
    !guest() ? readJson<Archived>(keyFor(id, revision) + '.json') : null
  async function live({ id, revision, reprocess }: Request) {
    const row = must(
      (await store.catalog(reprocess)).sources.find((s) => s.item.id === id),
      'This document moved or was removed. Refresh the collection and check the original.',
    )
    must(
      !revision || revision === row.revision,
      'That revision is no longer available. Open the latest version and check the passage.',
    )
    return row
  }
  async function detail(row: Source): Promise<Detail> {
    const { item, revision } = row
    const body = row.entry.doc.markdown
    const files = row.files.map(({ name, text }) => ({ name, text, parts: transcriptParts(text) }))
    for (const file of row.originals) files.push(await file.inspect())
    return { item, revision, body, sections: sections(body), files, inspected: await marks(keyFor(item.id, revision)) }
  }
  async function open(input: Request): Promise<Detail> {
    if (input.revision && !input.reprocess) {
      const archive = await saved(input.id, input.revision)
      if (archive) return { ...archive.detail, inspected: await marks(keyFor(input.id, input.revision)) }
    }
    return detail(await live(input))
  }
  async function archive(row: Source) {
    must(!guest(), 'Only the owner can pin a source.')
    if (await saved(row.item.id, row.revision)) return
    const snapshot = await detail(row)
    const originals = row.files.map((f) => ({ name: f.name, bytes: f.data.toString('base64') }))
    for (const f of row.originals) originals.push({ name: f.name, bytes: (await f.read()).toString('base64') })
    await writeJson(keyFor(row.item.id, row.revision) + '.json', { detail: snapshot, originals })
  }
  async function original(id: string, revision: string, name: string) {
    const existing = await saved(id, revision)
    if (existing) return Buffer.from(must(existing.originals.find((f) => f.name === name)).bytes, 'base64')
    const row = await live({ id, revision })
    const transcript = row.files.find((f) => f.name === name)
    if (transcript) return transcript.data
    return must(
      row.originals.find((f) => f.name === name),
      'Attachment unavailable. Check the original document.',
    ).read()
  }
  async function inspect(input: { id: string; revision: string; index: number; read: boolean }) {
    const key = keyFor(input.id, input.revision)
    return withProcessLock(key + '.lock', async () => {
      const d = await open(input)
      const part = [...d.sections, ...d.files.flatMap((f) => f.parts)][input.index]
      must(part?.text.trim(), 'This location has no readable text.')
      const next = new Set(d.inspected)
      if (input.read) next.add(input.index)
      else next.delete(input.index)
      await writeJson(key + '.read.json', [...next])
      return [...next]
    })
  }
  async function history(id: string, approve?: string, reprocess = false): Promise<History> {
    const file = path.join(root, hash(id))
    return withProcessLock(file + '.lock', async () => {
      const editions = (await readJson<Edition[]>(file + '.json')) ?? []
      const previous = editions.at(-1)
      const required = (await readJson<string[]>(file + '.gaps.json')) ?? []
      let current: Edition
      let rows: Source[]
      let stale: string | undefined
      let gaps = [...required]
      try {
        const { collections } = await store.read()
        const collection = must(collections.find((c) => c.id === id))
        rows = await members(await store.catalog(reprocess || !!approve), collection, collections)
        const sources: Evidence[] = []
        for (const row of rows) sources.push(evidence(await detail(row)))
        const version = hash(
          JSON.stringify([collection.revision, sources.map((s) => [s.sourceId, s.revision, s.issues])]),
        )
        current = { collection: id, sources, version, created: now() }
        const present = new Set(rows.map((s) => s.item.id))
        gaps.push(
          ...collection.include
            .filter((k) => !present.has(k) && !collection.exclude.includes(k))
            .map((k) => 'Missing · ' + k),
        )
        const last = await readJson<Edition>(file + '.last.json')
        if (last?.version !== version) await writeJson(file + '.last.json', current)
      } catch (error) {
        if (approve) throw error
        current = must(
          (await readJson<Edition>(file + '.last.json')) ?? previous,
          'Could not refresh this collection. Check the definition and attachments, then retry.',
        )
        rows = []
        stale =
          'Refresh failed. Showing the last successful result. Check the collection filters and attachments, then retry.'
      }
      if (approve) {
        must(
          current.version === approve,
          'Sources changed during review. Refresh and review the changes before pinning.',
        )
        for (const row of rows) await archive(row)
        if (previous?.version !== current.version) {
          editions.push(current)
          await writeJson(file + '.json', editions)
        }
      }
      return { current, editions, changes: changes(editions.at(-1), current), gaps, stale }
    })
  }
  async function gap(id: string, label: string, remove: boolean) {
    const file = path.join(root, hash(id))
    must((await store.read()).collections.some((c) => c.id === id))
    await withProcessLock(file + '.lock', async () => {
      const values = new Set(await readJson<string[]>(file + '.gaps.json'))
      if (remove) values.delete(label)
      else values.add(label)
      await writeJson(file + '.gaps.json', [...values])
    })
  }
  async function project(project: string, id?: string, remove = false): Promise<Links> {
    const file = path.join(root, 'projects', hash(project) + '.json')
    const ids = await withProcessLock(file + '.lock', async () => {
      const list = new Set(await readJson<string[]>(file))
      if (id) {
        if (remove) list.delete(id)
        else {
          must((await store.read()).collections.some((c) => c.id === id))
          list.add(id)
        }
        await writeJson(file, [...list])
      }
      return [...list]
    })
    const state = await store.read()
    const primary = state.collections.find((c) => c.projectId === project)
    if (primary && !ids.includes(primary.id)) ids.unshift(primary.id)
    return Promise.all(
      ids.map(async (key) => {
        const collection = state.collections.find((c) => c.id === key)
        let report: History
        try {
          report = await history(key)
        } catch (error) {
          if (!(error instanceof CollectionError)) throw error
          return { id: key, name: collection?.name ?? key, gaps: [error.message] }
        }
        const { editions, changes, gaps, stale } = report
        const approved = editions.at(-1)
        // The edition is immutable. Inspection progress belongs to the exact revision, even after pinning.
        if (approved) {
          for (const source of approved.sources) source.inspected = await marks(keyFor(source.item.id, source.revision))
        }
        return { id: key, name: collection?.name ?? key, approved, changes, gaps, stale }
      }),
    )
  }
  // Read pin archives only. Never fall through to a newer live version, and
  // never pass originals, delivery permissions or recording bytes to a review.
  async function reviewContext(id: string) {
    if (guest()) return undefined
    const links = await project(id)
    const seen = new Set<string>()
    const gaps = new Set<string>()
    const sources: PinnedProjectSource[] = []
    let remaining = 40000
    let omitted = 0
    for (const link of links) {
      for (const gap of link.gaps) gaps.add(gap)
      if (link.stale) gaps.add(link.name + ' · ' + link.stale)
      if (!link.approved || link.stale) continue
      const changed = new Set([
        ...(link.changes?.changed.map((s) => s.before.sourceId) ?? []),
        ...(link.changes?.removed.map((s) => s.sourceId) ?? []),
      ])
      for (const source of link.approved.sources) {
        const key = source.sourceId + source.revision
        if (seen.has(key)) continue
        seen.add(key)
        if (changed.has(source.sourceId)) {
          gaps.add(source.item.title + ' has changed or left the collection since review. Check Documents.')
          continue
        }
        if (!remaining || sources.length >= 20) {
          omitted++
          continue
        }
        const snapshot = (await saved(source.item.id, source.revision))?.detail
        if (!snapshot || snapshot.revision !== source.revision || snapshot.item.id !== source.item.id) {
          gaps.add('Missing pinned version of ' + source.item.title)
          continue
        }
        const full = [snapshot.body, ...snapshot.files.map((file) => file.name + '\n' + file.text)].join('\n')
        const text = full.slice(0, Math.min(remaining, 8000))
        remaining -= text.length
        sources.push({
          title: source.item.title,
          revision: source.revision,
          edition: link.approved.version,
          text,
          partial: source.coverage === 'partial' || text.length !== full.length,
        })
      }
    }
    return sources.length || gaps.size ? { sources, gaps: [...gaps].slice(0, 40), omitted } : undefined
  }
  return {
    reviewContext,
    open,
    original,
    inspect,
    history,
    gap,
    project,
    async cite(input: Request) {
      if (guest()) throw new CollectionError('A guest cannot retain a private copy of a shared source.')
      if (!input.revision || !(await saved(input.id, input.revision))) await archive(await live(input))
    },
  }
}
