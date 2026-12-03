import { slackConnection } from './agentSlack.ts'
import { SlackConnectionError, slackWorkspaceUrl, type SlackCredentials } from './connection.ts'

export class SlackApiError extends Error {
  constructor(readonly code: string) {
    super(`Slack returned ${code}.`)
  }
}

export async function getSlackCredentials(
  workspaceUrl: string,
): Promise<(SlackCredentials & { cookie: string }) | undefined> {
  try {
    const credentials = await slackConnection.credentials(workspaceUrl)
    return { ...credentials, cookie: credentials.cookie ?? '' }
  } catch {
    return undefined
  }
}

/**
 * Call Slack's edge cache API (edgeapi.slack.com) on the same keychain creds —
 * lookups the classic API no longer serves under Enterprise Grid, e.g.
 * usergroups. `scopeId` picks the cache: the enterprise (E…) or a team (T…).
 * Edge successes carry no `ok` field; failures carry `ok: false`.
 */
export async function requestSlackEdgeApi(
  creds: SlackCredentials,
  scopeId: string,
  path: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
  if (!creds.cookie) return undefined
  const timeout = AbortSignal.timeout(10_000)
  try {
    signal?.throwIfAborted()
    const response = await fetch(`https://edgeapi.slack.com/cache/${scopeId}/${path}`, {
      method: 'POST',
      headers: {
        Cookie: `d=${encodeURIComponent(creds.cookie)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: creds.token, ...payload }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const json = (await response.json()) as Record<string, unknown>
    if (json.ok === false && /^(invalid_auth|token_expired|token_revoked|not_authed)$/.test(String(json.error)))
      await slackConnection.reportFailure(creds, 'expired')
    else if (response.status === 429) await slackConnection.reportFailure(creds, 'network')
    return json.ok === false ? undefined : json
  } catch {
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    await slackConnection.reportFailure(creds, 'network').catch(() => {})
    return undefined
  }
}

export async function slackEdgeApiCall(
  workspaceUrl: string,
  scopeId: string,
  path: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  const creds = await getSlackCredentials(workspaceUrl)
  if (!creds) return undefined
  return requestSlackEdgeApi(creds, scopeId, path, payload)
}

export async function slackApiCall(
  workspaceUrl: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  try {
    return await requestSlackApi(await slackConnection.credentials(workspaceUrl), method, params)
  } catch {
    return undefined
  }
}

/** Reuse the selected session across requests and preserve the failure reason for interactive reads. */
export async function requestSlackApi(
  creds: SlackCredentials,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const workspace = slackWorkspaceUrl(creds.workspace)
  const formBody = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue
    formBody.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
  }
  formBody.set('token', creds.token)

  const connectionFailure = async (reason: 'expired' | 'network') => {
    await slackConnection.reportFailure(creds, reason).catch(() => {})
    return new SlackConnectionError({ reason, workspace })
  }
  const timeout = AbortSignal.timeout(10_000)
  let response: Response
  let json: Record<string, unknown> | undefined
  try {
    signal?.throwIfAborted()
    response = await fetch(`${workspace}/api/${method}`, {
      method: 'POST',
      headers: {
        ...(creds.cookie ? { Cookie: `d=${encodeURIComponent(creds.cookie)}`, Origin: 'https://app.slack.com' } : {}),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status !== 429) json = (await response.json()) as Record<string, unknown>
  } catch {
    signal?.throwIfAborted()
    throw await connectionFailure('network')
  }
  signal?.throwIfAborted()
  if (response.status === 429) {
    await slackConnection.reportFailure(creds, 'network').catch(() => {})
    throw new SlackApiError('ratelimited')
  }
  if (response.ok && json?.ok === true) return json
  const error = json?.error
  const code = typeof error === 'string' && /^[a-z][a-z_0-9]{0,63}$/.test(error) ? error : 'invalid_response'
  if (/^(invalid_auth|token_expired|token_revoked|account_inactive|not_authed)$/.test(code))
    throw await connectionFailure('expired')
  throw new SlackApiError(code)
}
