export class FutureRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
  }
}

export async function futureRequest<T>(url: string, data?: unknown): Promise<T> {
  const response = await fetch(`/future/_api${url}`, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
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
