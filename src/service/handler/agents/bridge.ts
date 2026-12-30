import { z } from 'zod'
import { AgentChat, AssignmentReport, type AgentMessage, type AssignmentCommand } from '#lib/agents/assignments.ts'
import { chatStreamType, ChatStreamError, readChatStream, type ChatObserver } from '#lib/agents/chatStream.ts'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { isChatPng, maxImageBytes } from '#lib/agents/image.ts'
import { maintenanceReport } from '#lib/agents/maintenance/report.ts'
import { updateReview, type UpdateAnswer } from '#lib/agents/maintenance/review.ts'
import { selfKey } from '#lib/agents/types.ts'
import { discussionReport } from '#lib/involvement/discussion.ts'
import { pendingReport, reviewReport, receiptReport, type Decision } from '#lib/involvement/protocol.ts'
import { AgentAppDetail, AgentAppsReport, SkyAppSummary } from '#lib/views/apps.ts'
import { AssignmentView } from '#lib/views/schema.ts'

export async function readReport<T extends { agent: string }>(
  response: Response,
  key: string,
  schema: z.ZodType<T>,
  limit = 1_000_000,
) {
  const value = await readGuestJson(response, limit)
  const result = schema.safeParse(value)
  if (!result.success || result.data.agent !== key)
    throw new AgentError('The VM did not confirm the expected agent identity. Check the agent setup before retrying.')
  return result.data
}

export async function readGuestJson(response: Response, limit: number): Promise<unknown> {
  if (!response.body || !response.headers.get('content-type')?.startsWith('application/json')) {
    throw new AgentError('The agent does not support this request yet. Update Sky in its notebook and retry.')
  }
  // The VM is isolated and its responses are untrusted, including error text and size headers.
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    text += decoder.decode(chunk.value, { stream: true })
    if (text.length > limit) {
      await reader.cancel()
      throw new AgentError('The agent’s response is too large. Open its notebook to review the work.')
    }
  }
  const value = JSON.parse(text + decoder.decode())
  if (!response.ok) {
    if (response.status === 409 && typeof value?.message === 'string') throw new AgentError(value.message.slice(0, 400))
    throw new AgentError('Could not reach the agent. Check its Sky version and project settings.')
  }
  return value
}

/** The background host check already holds the registration lock and has verified the VM mappings. */
export function involvementPeer(port: number, key: string) {
  const url = 'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/requests'
  const options = { redirect: 'error', signal: AbortSignal.timeout(4000) } as const
  return {
    async pending() {
      const response = await fetch(url, options)
      if (response.status === 404) return []
      return (await readReport(response, key, pendingReport, 4096)).versions
    },
    async read(version: string) {
      return (await readReport(await fetch(url + '/' + encodeURIComponent(version), options), key, reviewReport)).item
    },
    async discuss(version: string, id: string) {
      const response = await fetch(url + '/' + encodeURIComponent(version), {
        ...options,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, id }),
      })
      if (response.status === 404 || response.status === 405) return 'unsupported' as const
      if (response.status === 503) return 'unavailable' as const
      const result = await readReport(response, key, discussionReport)
      if (result.version !== version || result.id !== id) throw new AgentError('The agent answered a different review.')
      return result.reply
    },
    async answer(version: string, decision: Decision) {
      const response = await fetch(url, {
        ...options,
        method: 'POST',
        body: JSON.stringify({ version, decision }),
        headers: { 'Content-Type': 'application/json' },
      })
      const result = await readReport(response, key, receiptReport, 4096)
      if (result.received !== version) throw new AgentError('The agent did not confirm the reviewed proposal.')
    },
  }
}

export async function maintenanceRequest(port: number, key: string) {
  const response = await fetch('http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/maintenance', {
    redirect: 'error',
    signal: AbortSignal.timeout(2500),
  })
  if (response.status === 404) return
  return readReport(response, key, maintenanceReport, 32_768)
}

export async function updateRequest(host: AgentsHost, key: string, id: string, input?: UpdateAnswer) {
  const port = await host.assignmentPort(key)
  const url = 'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/maintenance/' + encodeURIComponent(id)
  const send = async (body?: UpdateAnswer) => {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    })
    if (!response.ok)
      throw new AgentError('The maintenance report changed or is unavailable. Reload it before answering.')
    const report = await readReport(response, key, updateReview, 100_000)
    if (report.id !== id) throw new AgentError('The update changed. Open the latest report.')
    return report
  }
  const report = await send()
  if (!input) return report
  if (report.target !== input.target || report.revision !== input.revision)
    throw new AgentError('The question or permission changed. Reload the report. Your answer was not sent.')
  return send(input)
}

export async function agentRequest(
  host: AgentsHost,
  key: string,
  input?: AssignmentCommand,
  id?: string,
  sample?: string,
  registration?: string,
) {
  // Ask for the extra status only on list reads. Older hosts expect a strict assignment report.
  const query = id
    ? '?id=' + encodeURIComponent(id) + '&progress=1&reports=1'
    : input
      ? ''
      : '?initiative=1&progress=1&actions=1'
  return exchange(
    host,
    key,
    'assignments',
    AssignmentReport,
    input,
    query + (sample ? '&sample=' + encodeURIComponent(sample) : ''),
    undefined,
    registration,
  )
}

// Read only the bounded decision summaries. An older guest returns its normal list without this field.
export async function agentHistory(host: AgentsHost, key: string) {
  const report = await exchange(host, key, 'assignments', AssignmentReport, undefined, '?history=1')
  return report.requestHistory
}

export async function chatRequest(
  host: AgentsHost,
  key: string,
  input?: AgentMessage,
  before?: string,
  observe?: ChatObserver,
  registration?: string,
) {
  // Older hosts validate a strict report. Only request the extra image reference on the live page.
  const query = before ? '?before=' + encodeURIComponent(before) : '?latestImage=1'
  return exchange(
    host,
    key,
    'chat',
    AgentChat,
    input,
    query + '&documents=1&progress=1&reports=1',
    observe,
    registration,
  )
}

/** Only the owner initiates requests. Neither caller can provide a URL, headers or a callback. */
async function exchange<T extends AssignmentReport>(
  host: AgentsHost,
  key: string,
  channel: 'assignments' | 'chat',
  schema: z.ZodType<T>,
  input: AssignmentCommand | AgentMessage | undefined,
  query: string,
  observe?: ChatObserver,
  registration?: string,
) {
  const port = await host.assignmentPort(key, registration)
  const streaming = channel === 'chat' && observe && input && !('action' in input)
  if (input) void host.software?.prepare(key)
  if (input) void host.broker?.prepare(key)
  if (channel === 'chat' && !(input && 'app' in input && input.app)) await host.inference?.prepareChat(key, !!input)
  const url = 'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/' + channel
  const options = { redirect: 'error', signal: AbortSignal.timeout(15000) } as const
  let finish: ((reported: boolean, selected?: string) => Promise<void>) | undefined
  try {
    const get = (suffix: string) => fetch(url + suffix, options).then((response) => readReport(response, key, schema))
    const features =
      'completion=1&decisions=1&visibility=1&categories=1&schedule=1&views=1&capacity=1&requestTimes=1&workspacePhotos=1&requestIdentity=1&appTargets=1'
    if (!input) return await get(query + '&' + features)
    // Verify the protocol and recipient before handing any owner text to a running guest.
    const attached = channel === 'chat' && 'document' in input && input.document
    const recipient = await get(attached ? '?check=1&documents=1' : '?check=1')
    if (attached && !('acceptsDocuments' in recipient && recipient.acceptsDocuments))
      throw new AgentError(
        'This agent needs a Sky update to read attachments. Update its notebook and retry. No document was sent.',
      )
    finish = await host.broker?.beginWork(
      key,
      'action' in input ? input.action : 'chat',
      'requestId' in input ? input.requestId : undefined,
      'id' in input ? input.id : 'replyTo' in input ? input.replyTo?.id : undefined,
    )
    const response = await fetch(
      url + (channel === 'chat' ? '?documents=1&' : '?') + 'progress=1&reports=1&' + features,
      {
        ...options,
        signal: channel === 'chat' ? AbortSignal.timeout(190_000) : options.signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(streaming && { Accept: chatStreamType }) },
        body: JSON.stringify(input),
      },
    )
    const report =
      streaming && response.headers.get('content-type')?.startsWith(chatStreamType)
        ? schema.parse(await readChatStream(response, key, input.requestId, observe, (value) => AgentChat.parse(value)))
        : await readReport(response, key, schema)
    const selected = workReference(report, input)
    // A logging failure after dispatch must not invite a duplicate submission.
    await finish?.(true, selected).catch(() => {})
    return report
  } catch (error) {
    await finish?.(false).catch(() => {})
    if (error instanceof ChatStreamError) throw new AgentError(error.message)
    if (error instanceof AgentError) throw error
    throw new AgentError('The agent did not confirm the request. Refresh to check its progress before retrying.')
  }
}

function workReference(report: AssignmentReport | AgentChat, input: AssignmentCommand | AgentMessage) {
  if ('action' in input) return report.selected?.id
  return 'turns' in report ? report.turns.find((t) => t.requestId === input.requestId)?.workId : undefined
}

/** Fetch only a turn's PNG on the registered guest. Never let VM content choose an origin or file path. */
export async function chatImage(host: AgentsHost, key: string, requestId: string) {
  const port = await host.assignmentPort(key)
  const url =
    'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/chat/' + encodeURIComponent(requestId) + '/image'
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!response.ok || !response.body || response.headers.get('content-type') !== 'image/png') {
    await response.body?.cancel()
    return null
  }
  let length = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > maxImageBytes) return null
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  return isChatPng(data) ? data : null
}

// While a VM is upgrading it can still list archived summaries beside its live servers.
const serverList = AgentAppsReport.extend({
  apps: z
    .array(SkyAppSummary)
    .max(60)
    .transform((items) => items.filter((item) => item.server !== undefined)),
}).pipe(AgentAppsReport)

/** List the servers in the running guest. */
export async function agentApps(host: AgentsHost, key: string, registration?: string) {
  const port = await host.assignmentPort(key, registration)
  const response = await fetch('http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/apps?servers=1', {
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  })
  if (response.status === 404) return { protocol: 1 as const, agent: key, apps: [] }
  return readReport(response, key, serverList, 256_000)
}

/** Read only the app title delaying an update. Settings must still open if an older guest is unreachable. */
export async function waitingForApp(host: AgentsHost, key: string, registration: string) {
  const port = await host.assignmentPort(key, registration)
  const response = await fetch('http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/app-update', {
    redirect: 'error',
    signal: AbortSignal.timeout(1200),
  })
  if (!response.ok) return
  const schema = z.strictObject({ agent: z.string().max(40), title: SkyAppSummary.shape.title.optional() })
  return (await readReport(response, key, schema, 2048)).title
}

/** Fetch a server description. The application itself never enters the parent renderer. */
export async function agentApp(host: AgentsHost, key: string, slug: string, registration?: string) {
  const port = await host.assignmentPort(key, registration)
  const response = await fetch(
    'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/apps/' + encodeURIComponent(slug) + '?servers=1',
    {
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    },
  )
  if (response.status === 404) return null
  const detail = await readReport(response, key, AgentAppDetail, 256_000)
  if (detail.app.slug !== slug || detail.app.source !== 'agent') return null
  return { ...detail, port }
}

const ChatViewReport = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  view: AssignmentView,
})

/** Fetch one chat turn's interactive view from a running agent VM for host-side compilation. */
export async function chatView(host: AgentsHost, key: string, requestId: string) {
  const port = await host.assignmentPort(key)
  const response = await fetch(
    'http://127.0.0.1:' + port + '/agents/_api/' + selfKey + '/chat/' + encodeURIComponent(requestId) + '/view',
    {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    },
  )
  if (response.status === 404) return null
  return (await readReport(response, key, ChatViewReport, 256_000)).view
}
