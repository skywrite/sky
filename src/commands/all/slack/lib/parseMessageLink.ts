export type ParsedMessageLink = {
  channelId: string
  /** Message ts in dotted API form, e.g. "1739447467.000123" */
  messageTs: string
  /** Thread root ts — the thread_ts query param when the link carries one, else the message's own ts */
  rootTs: string
}

export type SlackPermalink = ParsedMessageLink & { origin: string; link: string }

/** p-link digits are epoch seconds + 6 fractional digits; the API's dotted form splits before the last 6 */
function toDottedTs(digits: string): string {
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`
}

function parseMessagePath(url: URL): ParsedMessageLink | undefined {
  const match = url.pathname.match(/\/(?:archives|messages)\/([A-Z0-9]+)\/p(\d{10,})$/)
  if (!match) return undefined
  const messageTs = toDottedTs(match[2])
  return { channelId: match[1], messageTs, rootTs: url.searchParams.get('thread_ts') ?? messageTs }
}

/** An HTTPS Slack message URL suitable for opening from a saved document. */
export function parseSlackPermalink(link: string | undefined): SlackPermalink | undefined {
  if (!link) return undefined
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return undefined
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !(url.hostname.endsWith('.slack.com') || url.hostname.endsWith('.slack-gov.com'))
  ) {
    return undefined
  }
  const parsed = parseMessagePath(url)
  return parsed && { ...parsed, origin: url.origin, link: url.href }
}

/**
 * Parse channel + message identity out of a Slack message link without asking
 * Slack — workspace and app message URLs and slack://
 * deeplinks. A reply link only names its thread root when it carries a
 * thread_ts param, so a bare reply p-link parses with rootTs equal to its own
 * ts. Links that don't name a message (client views, non-Slack URLs) return
 * undefined.
 */
export default function parseMessageLink(link: string): ParsedMessageLink | undefined {
  try {
    const url = new URL(link.trim())
    const messagePath = parseMessagePath(url)
    if (messagePath) return messagePath

    if (url.protocol === 'slack:') {
      const channelId = url.searchParams.get('id')
      const message = url.searchParams.get('message') ?? ''
      const messageTs = /^\d{10,}\.\d{6}$/.test(message)
        ? message
        : /^\d{10,}$/.test(message)
          ? toDottedTs(message)
          : undefined
      if (channelId && messageTs)
        return { channelId, messageTs, rootTs: url.searchParams.get('thread_ts') ?? messageTs }
    }
  } catch {
    /* not a URL */
  }
  return undefined
}
