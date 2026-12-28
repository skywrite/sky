import { z } from 'zod'
import { DATASET_PAGE_BYTES, datasetId, viewQuery, type Page, type ViewQuery } from '#lib/datasets/protocol.ts'

const alias = datasetId.refine(
  (key) => key !== 'prototype' && !Object.hasOwn(Object.prototype, key),
  'Choose a different query name.',
)
export const viewBindings = z.object({
  dataset: viewQuery
    .optional()
    .describe('A single query or aggregate for data.dataset.rows. Omit revision for live data.'),
  datasets: z
    .record(alias, viewQuery)
    .refine((queries) => Object.keys(queries).length > 0, 'Include at least one named query.')
    .optional()
    .describe(
      'Map names to queries or aggregates. Each data.datasets[name] has rows of plain values, matched, next and revision. Omit revision to refresh on open.',
    ),
})
export type ViewBindings = z.infer<typeof viewBindings>
export type ViewLookup = (query: ViewQuery, signal?: AbortSignal) => Promise<unknown>

// Keep as App receives a materialized Chat view. Save only its settings and live queries.
export function staticAppData({ data, dataset, datasets }: ViewBindings & { data?: string }) {
  if (!data || (!dataset && !datasets)) return data
  const settings = JSON.parse(data) as unknown
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return data
  // Preserve the original JSON and revision when the caller already supplied only settings.
  const removeSingle = dataset && 'dataset' in settings
  const removeNamed = datasets && 'datasets' in settings
  if (!removeSingle && !removeNamed) return data
  if (removeSingle) delete settings.dataset
  if (removeNamed) delete settings.datasets
  return Object.keys(settings).length ? JSON.stringify(settings) : undefined
}

// Each read goes through the caller's permissions. Publish only values, and only after every read succeeds.
export async function resolveViewData(
  input: ViewBindings & { data?: string },
  lookup?: ViewLookup,
  signal?: AbortSignal,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  let data: Record<string, unknown> = {}
  if (input.data) {
    try {
      const parsed = JSON.parse(input.data) as unknown
      data =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : { value: parsed }
    } catch {
      return { ok: false, error: 'App data is not valid JSON.' }
    }
  }

  const bindings = viewBindings.safeParse(input)
  if (!bindings.success)
    return { ok: false, error: 'Check the dataset query names and use only queries or aggregates.' }
  const { dataset, datasets } = bindings.data
  const queries: [string | undefined, ViewQuery][] = Object.entries(datasets ?? {})
  if (dataset) queries.unshift([undefined, dataset])
  const named: Record<string, unknown> = {}
  let bytes = 0
  // The catalog serializes reads. Avoid queuing the rest if a query fails or the view is cancelled.
  for (const [key, query] of queries) {
    signal?.throwIfAborted()
    const label = key ? 'dataset query “' + key + '”' : 'the dataset query'
    let page: Page | undefined
    try {
      page = (await lookup?.(query, signal)) as Page | undefined
    } catch {
      // An inaccessible source and a missing grant should reveal the same information.
      page = undefined
    }
    signal?.throwIfAborted()
    if (!page || !Array.isArray(page.rows) || !Array.isArray(page.warnings))
      return { ok: false, error: 'Could not refresh ' + label + '. Check the query and access in Datasets.' }
    if (page.warnings.length)
      return { ok: false, error: 'Resolve the warnings for ' + label + ' in Datasets and refresh.' }
    const values = {
      rows: page.rows.map((row) => row.values),
      matched: page.matched,
      next: page.next,
      revision: page.revision,
    }
    if (key === undefined) data.dataset = values
    else {
      // Share the existing page budget across named results without limiting the number of sources.
      bytes += Buffer.byteLength(JSON.stringify({ [key]: values }))
      if (bytes > DATASET_PAGE_BYTES)
        return {
          ok: false,
          error: 'The combined dataset results are too large. Select fewer rows or columns, or use aggregates.',
        }
      named[key] = values
    }
  }
  if (datasets) data.datasets = named
  return { ok: true, data }
}
