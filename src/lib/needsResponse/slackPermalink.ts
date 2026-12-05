import { browserMessageLink, isEnterpriseSlackWorkspace } from '#commands/all/slack/land/lib/links.ts'
import { SlackApiError } from '#commands/all/slack/lib/slack-api.ts'

type SlackApi = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

export async function resolveNeedsResponseSlackPermalink(
  workspace: string,
  channel: string,
  ts: string,
  api: SlackApi,
): Promise<string | undefined> {
  if (!isEnterpriseSlackWorkspace(workspace)) {
    try {
      const result = await api('chat.getPermalink', { channel, message_ts: ts })
      return typeof result.permalink === 'string' ? result.permalink : undefined
    } catch (error) {
      if (!(error instanceof SlackApiError) || error.code !== 'enterprise_is_restricted') throw error
    }
  }

  // Enterprise Grid restricts chat.getPermalink. A reply's own record supplies its thread root.
  const result = await api('conversations.replies', { channel, ts, limit: 1 })
  const message = Array.isArray(result.messages) ? result.messages.find((entry) => entry?.ts === ts) : undefined
  if (!message) return undefined
  const threadTs: unknown = message.thread_ts
  if (threadTs != null && (typeof threadTs !== 'string' || !/^\d+\.\d{6}$/.test(threadTs))) return undefined
  return browserMessageLink(workspace, channel, ts, threadTs ?? undefined)
}
