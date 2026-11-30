import type { Row } from './model.ts'

export interface SlackRecipients {
  channelHref?: string
}

/** Slack captures prefix channel names and IDs with #. */
export function isSlackChannel(name: string): boolean {
  return name.trimStart().startsWith('#')
}

function channelHref(link: string): string | undefined {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return undefined
  }
  if (url.username || url.password || url.port) return undefined
  if (url.protocol === 'slack:' && url.hostname === 'channel') {
    const team = url.searchParams.get('team') ?? ''
    const id = url.searchParams.get('id') ?? ''
    if (/^[TE][A-Z0-9]+$/.test(team) && /^[CG][A-Z0-9]+$/.test(id)) {
      return `https://app.slack.com/client/${team}/${id}`
    }
  }
  const slackHost = url.hostname.endsWith('.slack.com') || url.hostname.endsWith('.slack-gov.com')
  if (url.protocol !== 'https:' || !slackHost) return undefined
  const archive = /^\/archives\/([CG][A-Z0-9]+)(?:\/p\d+)?\/?$/.exec(url.pathname)
  if (archive) return `${url.origin}/archives/${archive[1]}`
  const client =
    url.hostname === 'app.slack.com' && /^\/client\/([TE][A-Z0-9]+)\/([CG][A-Z0-9]+)(?:\/|$)/.exec(url.pathname)
  if (client) return `${url.origin}/client/${client[1]}/${client[2]}`
  return undefined
}

export function readSlackRecipients(rows: readonly Row[]): SlackRecipients | undefined {
  const medium = rows.find((row) => row.key === 'medium')?.value
  if (typeof medium !== 'string' || medium.trim().toLowerCase() !== 'slack') return undefined

  const recipients = rows.find((row) => row.key === 'to')?.value
  const link = rows.find((row) => row.key === 'link')?.value
  // The source permalink identifies one channel. A list of channel names cannot be matched to it.
  const hasOneChannel = Array.isArray(recipients) && recipients.filter(isSlackChannel).length === 1
  return { channelHref: hasOneChannel && typeof link === 'string' ? channelHref(link) : undefined }
}
