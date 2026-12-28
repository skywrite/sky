import { viewQuery, type Page, type ViewQuery } from '#lib/datasets/protocol.ts'

export type ViewLookup = (query: ViewQuery, signal?: AbortSignal) => Promise<unknown>

// Only a bounded page of values enters the frame. A view cannot issue requests, even to its own source.
export async function viewData(lookup: ViewLookup | undefined, query: ViewQuery, signal?: AbortSignal) {
  const page = (await lookup?.(viewQuery.parse(query), signal)) as Page | undefined
  if (!page?.rows) throw new Error('Dataset unavailable. Check access in Datasets and reload this view.')
  if (page.warnings.length) throw new Error('Resolve the warnings in Datasets before using this view.')
  return { rows: page.rows.map((row) => row.values), matched: page.matched, next: page.next, revision: page.revision }
}
