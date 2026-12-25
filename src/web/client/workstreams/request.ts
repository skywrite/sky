export async function workstreamRequest<T>(
  path: string,
  method = 'GET',
  data?: unknown,
  signal?: AbortSignal,
  keepalive = false,
): Promise<T> {
  const bodyText = data === undefined ? undefined : JSON.stringify(data)
  const response = await fetch(`/workstreams/_api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: bodyText,
    // Browsers cap the outstanding body size for keepalive requests at 64 KiB.
    keepalive: keepalive && !!bodyText && new Blob([bodyText]).size < 65536,
    ...(signal ? { signal } : {}),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.message ?? `Sky could not complete this step (${response.status}).`)
  return body as T
}
