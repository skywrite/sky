import { z } from 'zod'
import { slackSourceUrl } from '#shared/models/Message/slack/files.ts'
import { slackMessageId } from '#shared/models/Message/slack/write.ts'
import { messageLink } from '../land/lib/links.ts'
import { parseMessageId } from '../pull/lib/entries.ts'
import { compareTs } from '../pull/lib/ts.ts'
import { slackConnection } from './agentSlack.ts'
import { SlackConnectionError } from './connection.ts'
import formatSlackTimestamp from './formatSlackTimestamp.ts'
import mapLimit from './mapLimit.ts'
import { parseSlackMessageLink } from './parseSlackMessageLink.ts'
import { pickUserName } from './resolveNames.ts'
import { requestSlackApi, SlackApiError } from './slack-api.ts'

const channelPattern = /^[CDG][A-Z0-9]+$/
const timestampPattern = /^\d{1,12}\.\d{1,6}$/
const PAGE_MESSAGES = 100
const PAGE_CHARS = 48_000

export function slackReadTimestamp(value: string): string | undefined {
  const ts = value.trim()
  if (!timestampPattern.test(ts)) return undefined
  const [seconds, micros] = ts.split('.')
  return `${seconds}.${micros.padEnd(6, '0')}`
}

type ThreadTarget = { channelId: string; ts: string; workspace?: string }

export function parseThreadTarget(thread: string, channel?: string): ThreadTarget | undefined {
  const value = thread.trim()
  const anchor = parseMessageId(value.replace(/^#/, ''))
  const pair = /^([CDG][A-Z0-9]+)-(\d+\.\d+)$/.exec(value)
  const coordinates = anchor ?? (pair ? { channelId: pair[1], ts: pair[2] } : { channelId: channel?.trim(), ts: value })
  const ts = slackReadTimestamp(coordinates.ts)
  if (ts && coordinates.channelId && channelPattern.test(coordinates.channelId))
    return { channelId: coordinates.channelId, ts }

  const { parsed } = parseSlackMessageLink(value)
  if (!parsed?.channelId || !channelPattern.test(parsed.channelId)) return undefined
  const rootTs = slackReadTimestamp(parsed.threadTs ?? parsed.messageTs ?? '')
  if (!rootTs) return undefined
  const url = new URL(parsed.link)
  if (url.protocol !== 'slack:' && (url.protocol !== 'https:' || url.username || url.password || url.port))
    return undefined
  return {
    channelId: parsed.channelId,
    ts: rootTs,
    workspace: parsed.linkType === 'workspace' ? url.origin : parsed.teamId,
  }
}

const timestamp = z
  .string()
  .regex(timestampPattern)
  .transform((value) => slackReadTimestamp(value)!)
const slackThreadPage = z.object({
  messages: z.array(
    z.object({
      ts: timestamp,
      thread_ts: timestamp.nullish(),
      text: z.string().nullish(),
      user: z.string().nullish(),
      username: z.string().nullish(),
      bot_id: z.string().nullish(),
      bot_profile: z.object({ name: z.string().nullish() }).nullish(),
      files: z
        .array(z.object({ title: z.string().nullish(), name: z.string().nullish(), permalink: z.string().nullish() }))
        .nullish(),
    }),
  ),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().nullish() }).nullish(),
})

type SlackThreadPage = z.infer<typeof slackThreadPage>

async function threadCredentials(target: ThreadTarget, workspace?: string) {
  try {
    return await slackConnection.credentials(workspace ?? target.workspace)
  } catch (error) {
    // An Enterprise Grid session can read a team link even when only the org is saved in Sky.
    if (
      !workspace &&
      target.workspace &&
      error instanceof SlackConnectionError &&
      error.issue.reason === 'missing' &&
      !error.issue.workspace
    )
      return slackConnection.credentials()
    throw error
  }
}

/** One live page, using Slack's timestamp order to resume after the last message we can deliver. */
export async function readSlackThread(input: {
  target: ThreadTarget
  workspace?: string
  after?: string
  timezone: string
  signal?: AbortSignal
}) {
  const { after, signal, target, timezone } = input
  const { channelId } = target
  signal?.throwIfAborted()
  const credentials = await threadCredentials(target, input.workspace)
  const { workspace } = credentials
  const api = (method: string, params: Record<string, unknown>) => requestSlackApi(credentials, method, params, signal)

  const fetchPage = async (ts: string): Promise<SlackThreadPage> => {
    const payload = await api('conversations.replies', { channel: channelId, ts, oldest: after, limit: PAGE_MESSAGES })
    const page = slackThreadPage.safeParse(payload)
    if (!page.success) throw new SlackApiError('invalid_response')
    return page.data
  }

  let threadTs = target.ts
  let page: SlackThreadPage
  try {
    page = await fetchPage(threadTs)
  } catch (error) {
    if (after || !(error instanceof SlackApiError) || error.code !== 'thread_not_found') throw error
    // A bare reply permalink may need Slack to tell us the parent timestamp.
    const result = await api('chat.getPermalink', { channel: channelId, message_ts: threadTs }).catch(() => undefined)
    signal?.throwIfAborted()
    const link = typeof result?.permalink === 'string' ? parseSlackMessageLink(result.permalink).parsed : undefined
    const parent = slackReadTimestamp(link?.threadTs ?? '')
    if (!parent || parent === threadTs || link?.channelId !== channelId) throw error
    threadTs = parent
    page = await fetchPage(threadTs)
  }

  if (!after) {
    const parent = page.messages.find((row) => row.ts === threadTs) ?? page.messages[0]
    if (!parent) throw new SlackApiError('thread_not_found')
    threadTs = parent.thread_ts ?? parent.ts
    if (!page.messages.some((row) => row.ts === threadTs)) page = await fetchPage(threadTs)
    if (!page.messages.some((row) => row.ts === threadTs)) throw new SlackApiError('invalid_response')
  }
  const rows = [...new Map(page.messages.map((row) => [row.ts, row])).values()]
    .filter((row) => !after || compareTs(row.ts, after) > 0)
    .sort((a, b) => compareTs(a.ts, b.ts))

  let remaining = PAGE_CHARS
  const selected: typeof rows = []
  for (const row of rows) {
    const size = JSON.stringify(row).length
    if (selected.length > 0 && size > remaining) break
    selected.push(row)
    remaining -= size
  }
  const more = selected.length < rows.length || Boolean(page.has_more || page.response_metadata?.next_cursor?.trim())
  const last = selected.at(-1)?.ts
  if (more && !last) throw new SlackApiError('incomplete_thread')

  const ids = [
    ...new Set(selected.flatMap((row) => (row.user && !row.username && !row.bot_profile?.name ? [row.user] : []))),
  ]
  // Display names are helpful, but a slow profile lookup should not hold up the Slack messages.
  const nameTimeout = AbortSignal.timeout(2_000)
  const nameSignal = signal ? AbortSignal.any([signal, nameTimeout]) : nameTimeout
  const names = new Map(
    await mapLimit(ids, 8, async (user) => {
      const result = await requestSlackApi(credentials, 'users.info', { user }, nameSignal).catch(() => undefined)
      const profile = result?.user as Record<string, unknown> | undefined
      return [user, profile && pickUserName(profile)] as const
    }),
  )
  signal?.throwIfAborted()

  const threadId = slackMessageId(channelId, threadTs)
  return {
    threadId,
    threadTs,
    channelId,
    workspace,
    link: messageLink(workspace, channelId, threadTs),
    timezone,
    messages: selected.map((row) => ({
      ts: row.ts,
      time: formatSlackTimestamp(row.ts, timezone),
      author:
        row.username ||
        row.bot_profile?.name ||
        (row.user && (names.get(row.user) ?? row.user)) ||
        row.bot_id ||
        'Unknown author',
      userId: row.user ?? undefined,
      text: row.text ?? '',
      link: messageLink(workspace, channelId, row.ts, threadTs),
      attachments: row.files?.map((file) => ({
        name: file.name || file.title || 'Slack attachment',
        link: slackSourceUrl(file.permalink ?? undefined),
      })),
    })),
    complete: !more,
    next: more && last ? { thread: threadId, workspace, after: last } : undefined,
  }
}
