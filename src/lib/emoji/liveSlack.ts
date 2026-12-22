/**
 * Live Slack workspace fetcher for `SlackEmojiStore`.
 *
 * Uses Sky's existing `slackConnection` and `requestSlackApi('emoji.list')`.
 * Never touches credentials when Slack is unconfigured or paused, and never
 * throws into a page render: any auth or network error degrades cleanly to
 * standard Unicode emojis alone.
 */

import { slackConnection } from '#commands/all/slack/lib/agentSlack.ts'
import { requestSlackApi } from '#commands/all/slack/lib/slack-api.ts'
import type { SlackEmojiCatalogPayload } from './slackStore.ts'

interface WhoAmIOutput {
  workspaces?: Array<{ workspace_url?: string }>
}

export function createLiveSlackEmojiFetcher(workspace?: string): () => Promise<SlackEmojiCatalogPayload | null> {
  return async () => {
    try {
      // Never probe credentials while Slack has an active issue (paused, expired, keychain denied, etc.).
      const issues = await slackConnection.issues()
      if (issues.length > 0) return null

      // Skip cleanly for users who have not connected a Slack workspace.
      const whoami = await slackConnection.run(['auth', 'whoami'])
      if (!whoami.success) return null
      const parsed = JSON.parse(whoami.stdout) as WhoAmIOutput
      if (!Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) return null

      const creds = await slackConnection.credentials(workspace)
      const response = await requestSlackApi(creds, 'emoji.list', {}, AbortSignal.timeout(8_000))
      const raw = response.emoji
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const emoji: Record<string, string> = {}
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === 'string') emoji[key] = value
      }
      return { workspace: creds.workspace, emoji }
    } catch {
      return null
    }
  }
}
