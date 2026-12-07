/** Sky Made's JSON routes. A failure carries the service's own sentence when it sent one. */
export async function madeApi<T>(route: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/made/_api' + route, {
    method: data === undefined ? 'GET' : 'POST',
    signal,
    ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  })
  const body = (await response.json().catch(() => ({}))) as { message?: string }
  if (!response.ok) throw new Error(body.message ?? 'Sky could not read the list of what it has made. Try again.')
  return body as T
}
