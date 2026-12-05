export type LinkType = 'workspace' | 'app' | 'deeplink'

type ParsedSlackLink = {
  link: string
  linkType: LinkType
  teamId?: string
  channelId?: string
  messageTs?: string
  threadTs?: string
}

export function parseSlackMessageLink(link: string): { parsed?: ParsedSlackLink; error?: string } {
  const trimmed = link.trim()
  if (!trimmed) {
    return { error: 'Slack link is empty.' }
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { error: 'Slack link is not a valid URL.' }
  }

  if (url.protocol === 'slack:') {
    return { parsed: parseDeepLink(url, trimmed) }
  }

  const hostname = url.hostname.toLowerCase()
  if (hostname === 'app.slack.com' || hostname === 'app.slack-gov.com') {
    return { parsed: parseAppLink(url, trimmed) }
  }

  if (hostname.endsWith('.slack.com') || hostname.endsWith('.slack-gov.com')) {
    return { parsed: parseWorkspaceLink(url, trimmed) }
  }

  return { error: `Unsupported Slack hostname: ${url.hostname}` }
}

function parseWorkspaceLink(url: URL, link: string): ParsedSlackLink {
  const pathParts = splitPath(url.pathname)
  let channelId: string | undefined
  let messageTs: string | undefined

  if (pathParts[0] === 'archives' || pathParts[0] === 'messages') {
    channelId = normalizeId(pathParts[1])
    messageTs = normalizeSlackTs(pathParts[2])
  }

  channelId = channelId || normalizeId(url.searchParams.get('cid'))
  messageTs =
    messageTs ||
    normalizeSlackTs(url.searchParams.get('message_ts')) ||
    normalizeSlackTs(url.searchParams.get('message'))

  const threadTs = normalizeSlackTs(url.searchParams.get('thread_ts'))

  return {
    link,
    linkType: 'workspace',
    teamId: normalizeId(url.searchParams.get('team')),
    channelId,
    messageTs: messageTs || threadTs,
    threadTs,
  }
}

function parseAppLink(url: URL, link: string): ParsedSlackLink {
  const pathParts = splitPath(url.pathname)
  if (pathParts[0] === 'archives') {
    return { ...parseWorkspaceLink(url, link), linkType: 'app' }
  }

  let teamId: string | undefined
  let channelId: string | undefined
  let messageTs: string | undefined
  let threadTs: string | undefined

  if (pathParts[0] === 'client') {
    teamId = normalizeId(pathParts[1])
    channelId = normalizeId(pathParts[2])

    const pointer = pathParts[3]
    if (pointer === 'thread') {
      const threadPart = pathParts[4]
      const parsedThread = parseThreadSegment(threadPart)
      channelId = parsedThread.channelId || channelId
      threadTs = parsedThread.threadTs
    } else {
      messageTs = normalizeSlackTs(pointer)
    }
  }

  channelId = channelId || normalizeId(url.searchParams.get('cid'))
  messageTs =
    messageTs ||
    normalizeSlackTs(url.searchParams.get('message_ts')) ||
    normalizeSlackTs(url.searchParams.get('message'))
  threadTs = threadTs || normalizeSlackTs(url.searchParams.get('thread_ts'))

  return {
    link,
    linkType: 'app',
    teamId: teamId || normalizeId(url.searchParams.get('team')),
    channelId,
    messageTs: messageTs || threadTs,
    threadTs,
  }
}

function parseDeepLink(url: URL, link: string): ParsedSlackLink {
  const teamId = normalizeId(url.searchParams.get('team'))
  const channelId = normalizeId(
    url.searchParams.get('id') || url.searchParams.get('channel') || url.searchParams.get('cid'),
  )
  const messageTs = normalizeSlackTs(
    url.searchParams.get('message') || url.searchParams.get('message_ts') || url.searchParams.get('ts'),
  )
  const threadTs = normalizeSlackTs(url.searchParams.get('thread_ts'))

  return {
    link,
    linkType: 'deeplink',
    teamId,
    channelId,
    messageTs: messageTs || threadTs,
    threadTs,
  }
}

function parseThreadSegment(input: string | undefined): { channelId?: string; threadTs?: string } {
  if (!input) return {}

  const splitAt = input.indexOf('-')
  if (splitAt === -1) return {}

  const channelId = normalizeId(input.slice(0, splitAt))
  const threadTs = normalizeSlackTs(input.slice(splitAt + 1))

  return { channelId, threadTs }
}

function splitPath(pathname: string): string[] {
  return pathname.split('/').filter((part) => part.length > 0)
}

function normalizeId(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const normalized = value.trim().toUpperCase()
  if (!normalized) return undefined
  if (!/^[A-Z0-9]+$/.test(normalized)) return undefined
  return normalized
}

function normalizeSlackTs(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const raw = value.trim()
  if (!raw) return undefined

  if (/^\d+\.\d+$/.test(raw)) {
    return raw
  }

  if (/^p\d+$/.test(raw)) {
    const digits = raw.slice(1)
    if (digits.length <= 6) return undefined
    return `${digits.slice(0, -6)}.${digits.slice(-6)}`
  }

  if (/^\d+$/.test(raw) && raw.length > 6) {
    return `${raw.slice(0, -6)}.${raw.slice(-6)}`
  }

  return undefined
}
