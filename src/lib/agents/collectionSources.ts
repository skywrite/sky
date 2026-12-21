import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { readJson } from '#lib/jobs/files.ts'

export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const receivedDocument = z.object({
  id: digest,
  revision: digest,
  title: z.string(),
  file: z.string().regex(/^[a-zA-Z0-9_-]+\.md$/),
  fingerprint: digest,
  partial: z.boolean().optional(),
  playback: digest.array().default([]),
  attachments: z.array(
    z.object({
      file: z.string().regex(/^[a-zA-Z0-9_-]+\.(?:vtt|srt|txt|md|pdf|xlsx?|csv|docx)$/i),
      fingerprint: digest,
    }),
  ),
})
export const receivedIndex = (stateDir: string) => path.join(stateDir, 'collections', 'received.json')
export interface SharedSource {
  id: string
  title: string
  content: string
  version: string
  truncated: boolean
  partial?: boolean
}
const stop = new Set(
  'the and for what did have last our you all about three these with from please them they how can would could should before after were that this when latest first recent'.split(
    ' ',
  ),
)
const words = (text: string) =>
  [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])
        .filter((w) => !stop.has(w))
        .map((w) => (w.length > 3 && !w.endsWith('ss') ? w.replace(/s$/, '') : w)),
    ),
  ].slice(0, 30)

type Delivery = z.infer<typeof receivedDocument>
const sourceId = (row: Delivery) => 'shared-' + row.id.slice(0, 16)
const deliveries = async (stateDir: string) =>
  receivedDocument.array().parse((await readJson(receivedIndex(stateDir))) ?? [])

// Consult only managed, unchanged deliveries in this guest. A local edit, a pasted link or a file
// placed beside a delivery never becomes evidence from the owner.
async function managedText(root: string, row: Delivery) {
  const file = path.join(root, 'library', 'Shared', row.file)
  if ((await realpath(file).catch(() => null)) !== file) return
  const contents = await readFile(file, 'utf8').catch(() => null)
  if (contents && createHash('sha256').update(contents).digest('hex') === row.fingerprint) return contents
}

// The receiver appends each delivery or update. Examine the newest first, then drain older changes.
export async function changedDocuments(base: string, stateDir: string, seen: Record<string, string>) {
  const sources: SharedSource[] = []
  const root = await realpath(base)
  for (const row of (await deliveries(stateDir)).reverse()) {
    const id = sourceId(row)
    if (seen[id] === row.fingerprint) continue
    const text = await managedText(root, row)
    if (!text) continue
    const content = text.slice(0, 4800)
    sources.push({
      id,
      version: row.fingerprint,
      title: row.title,
      content,
      truncated: text.length > content.length || !!row.partial,
      ...(row.partial && { partial: true }),
    })
    if (sources.length === 6) break
  }
  return sources
}

export async function collectionSources(
  base: string,
  stateDir: string,
  query: string,
  preferred?: string,
): Promise<SharedSource[]> {
  const terms = words(query)
  if (!terms.length && !preferred) return []
  const index = await deliveries(stateDir)
  if (!index.length) return []
  const root = await realpath(base)
  const best: { score: number; date: string; source: SharedSource }[] = []
  for (const row of index) {
    const contents = await managedText(root, row)
    if (!contents) continue
    const id = sourceId(row)
    const title = row.title.toLowerCase()
    const text = contents.toLowerCase()
    const hits = terms.filter((t) => text.includes(t))
    if (!hits.length && id !== preferred) continue
    const score = id === preferred ? Infinity : hits.reduce((n, t) => n + (title.includes(t) ? 5 : 1), 0)
    const anchor =
      hits
        .filter((t) => !title.includes(t))
        .map((t) => text.indexOf(t))
        .sort((a, b) => a - b)[0] ?? 0
    const excerpt =
      anchor > 3800 && id !== preferred
        ? contents.slice(0, 1400) + '\n…\n' + contents.slice(anchor - 900, anchor + 2400)
        : contents.slice(0, 4800)
    const source = {
      id,
      version: row.fingerprint,
      title: row.title,
      content: excerpt,
      truncated: contents.length > excerpt.length || !!row.partial,
      ...(row.partial && { partial: true }),
    }
    best.push({ score, date: row.file.slice(0, 10), source })
  }
  return best
    .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date) || a.source.id.localeCompare(b.source.id))
    .slice(0, 6)
    .map((row) => row.source)
}

export type SharedPassage = SharedSource & { offset: number; next?: number; total: number; partial: boolean }
export type ReadShared = (id: string, version: string, offset: number) => Promise<SharedPassage | undefined>

// A reference from the search results only identifies a delivery. Each read independently checks
// that it is still managed, unchanged and at the revision that supplied the excerpt.
export async function readShared(
  base: string,
  stateDir: string,
  id: string,
  version: string,
  offset: number,
): Promise<SharedPassage | undefined> {
  if (!Number.isSafeInteger(offset) || offset < 0) return
  const row = (await deliveries(stateDir)).find((r) => sourceId(r) === id && r.fingerprint === version)
  if (!row) return
  const text = await managedText(await realpath(base), row)
  if (!text || offset >= text.length) return
  const content = text.slice(offset, offset + 16000)
  const end = offset + content.length
  if (!(await deliveries(stateDir)).some((r) => r.id === row.id && r.fingerprint === version)) return
  return {
    id,
    version,
    title: row.title,
    offset,
    content,
    total: text.length,
    next: end < text.length ? end : undefined,
    truncated: offset > 0 || end < text.length,
    partial: !!row.partial,
  }
}
