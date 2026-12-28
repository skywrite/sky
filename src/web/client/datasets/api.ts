import type { AgentRef, Catalog, DatasetInfo } from '#lib/datasets/protocol.ts'

export async function datasetRequest<T>(route = '', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/datasets/_api' + route, {
    signal,
    ...(body !== undefined && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.message ?? 'Could not load Datasets. Check your connection and refresh.')
  return result as T
}
export const message = (e: unknown) => (e instanceof Error ? e.message : 'Check the dataset and try again.')
export const sameAgent = (a: AgentRef | null, b: AgentRef) => a?.key === b.key && a.registration === b.registration
export const ref = ({ key, registration }: AgentRef) => ({ key, registration })
export const providerName = { csv: 'CSV', sqlite: 'SQLite', tracking: 'Tracking' }
export function ownerName(dataset: DatasetInfo, catalog: Catalog) {
  if (!dataset.owner) return 'You'
  return catalog.agents?.find((agent) => sameAgent(dataset.owner, agent))?.name ?? dataset.owner.key + ' (unavailable)'
}
