const API = '/settings/_api/writing-voice'

export async function writingVoiceRequest<T>(
  route: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`${API}${route}`, {
    method,
    signal,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = (await response.json().catch(() => ({}))) as { message?: string }
  signal?.throwIfAborted()
  if (!response.ok) throw new Error(data.message ?? `Sky answered ${response.status}.`)
  return data as T
}
