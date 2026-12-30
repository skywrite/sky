import { gmailClientsToList } from '#commands/all/google/email/lib/resolveGmailClient.ts'
import { slackAuthStatus } from '#commands/all/slack/lib/authStatus.ts'
import { slackApiCall } from '#commands/all/slack/lib/slack-api.ts'
import { getThread, listThreads } from '#lib/google/gmail.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'

export interface SentWritingSample {
  medium: 'Email' | 'Slack'
  text: string
}

/** Strip quoted reply chains and standard email signatures so only the owner's own wording remains. */
export function cleanEmailSample(raw: string): string {
  const lines = raw.replaceAll('\r\n', '\n').split('\n')
  const kept: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^On .+ wrote:\s*$/i.test(trimmed)) break
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed)) break
    if (trimmed === '--') break
    if (trimmed.startsWith('>')) continue
    kept.push(line)
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 1500)
}

function cleanSlackSample(raw: string): string {
  return raw
    .replace(/<https?:\/\/[^|>]+\|([^>]+)>/g, '$1')
    .replace(/<https?:\/\/[^>]+>/g, '')
    .replace(/<@[A-Z0-9]+>/g, '@colleague')
    .replace(/\s+\n/g, '\n')
    .trim()
    .slice(0, 1000)
}

/**
 * Read a small sample of the owner's own recent sent Gmail and Slack messages (read-only)
 * to help Ghostwriter propose starter writing rules. Never throws if a service is disconnected.
 */
export async function fetchRecentSentSamples(options: {
  secrets?: SecretsProvider
}): Promise<{ samples: SentWritingSample[]; sources: string[] }> {
  const samples: SentWritingSample[] = []
  const sources: string[] = []

  if (options.secrets) {
    try {
      const { clients } = await gmailClientsToList({ secrets: options.secrets })
      for (const client of clients.slice(0, 2)) {
        const listed = await listThreads(client, { q: 'in:sent', limit: 8 }).catch(() => null)
        if (!listed?.length) continue
        let foundFromAccount = 0
        for (const ref of listed.slice(0, 6)) {
          if (samples.length >= 5) break
          const messages = await getThread(client, ref.id, { format: 'full' }).catch(() => null)
          const own = messages?.filter((msg) => msg.from?.address?.toLowerCase() === client.email.toLowerCase()).at(-1)
          const text = own?.bodyText ? cleanEmailSample(own.bodyText) : ''
          if (text.length < 35) continue
          samples.push({ medium: 'Email', text })
          foundFromAccount++
        }
        if (foundFromAccount > 0 && !sources.includes('Gmail')) sources.push('Gmail')
      }
    } catch {
      // Gmail unavailable or unconfigured — continue gracefully.
    }
  }

  try {
    const auth = await slackAuthStatus()
    if (auth.ok && auth.url) {
      const search = await slackApiCall(auth.url, 'search.messages', {
        query: 'from:me',
        count: 10,
        sort: 'timestamp',
        sort_dir: 'desc',
      })
      const matches =
        (search?.messages as { matches?: Array<{ text?: string; bot_id?: string }> } | undefined)?.matches ?? []
      let foundSlack = 0
      for (const match of matches) {
        if (foundSlack >= 4 || !match.text || match.bot_id) continue
        const text = cleanSlackSample(match.text)
        if (text.length < 25) continue
        samples.push({ medium: 'Slack', text })
        foundSlack++
      }
      if (foundSlack > 0) sources.push('Slack')
    }
  } catch {
    // Slack unavailable or unconfigured — continue gracefully.
  }

  return { samples, sources }
}
