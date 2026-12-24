/** Asks one of Sky's own pages. What it answers when it refuses is the error's message. */
export async function ask<T = unknown>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    ...(body !== undefined && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  }).catch(() => null)
  const data = await response?.json().catch(() => null)
  if (!response?.ok || !data)
    throw new Error(data?.message ?? data?.error ?? 'Sky is out of reach. Check your connection and try again.')
  return data as T
}
