export class FutureRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
  }
}

export async function futureRequest<T>(url: string, data?: unknown, keepalive = false): Promise<T> {
  const bodyText = data === undefined ? undefined : JSON.stringify(data)
  const response = await fetch(`/future/_api${url}`, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: bodyText,
    // Larger requests would be rejected even in the foreground by fetch's keepalive quota.
    keepalive: keepalive && !!bodyText && new TextEncoder().encode(bodyText).length <= 64 * 1024,
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok)
    throw new FutureRequestError(
      body.message ?? `Sky could not finish this step (${response.status}).`,
      response.status,
      body.code,
    )
  return body as T
}
