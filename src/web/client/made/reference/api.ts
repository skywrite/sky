/** The reference files' routes. A failure carries the service's own sentence when it sent one. */
export async function referenceApi<T>(route: string, data?: object): Promise<T> {
  const init: RequestInit =
    data === undefined
      ? {}
      : data instanceof FormData
        ? { method: 'POST', body: data }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
  const response = await fetch('/made/reference-files/_api' + route, init)
  const body = (await response.json().catch(() => ({}))) as { message?: string }
  if (!response.ok) throw new Error(body.message ?? 'Sky could not reach Reference Files. Try again.')
  return body as T
}
