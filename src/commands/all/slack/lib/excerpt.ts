import { replaceStandardEmojiInText } from '#lib/emoji/markdown.ts'

export type MessagePreview = {
  title?: string
  body?: string
  excerpt: string
}

const DEFAULT_MAX_CHARS = 160
const MAX_TITLE_CHARS = 80
const DECORATIVE_RULE = /^(?:[-=_*~─═━┄┅┈┉╌╍·•—–+#]\s*){3,}$/
const DECORATED_HEADING = /^[-=_─═━~*]{3,}\s+(.+?)\s+[-=_─═━~*]{3,}$/
const FENCE_LINE = /^```[\w-]*\s*$/
const BLOCKQUOTE_PREFIX = /^(?:>>>|>(?:\s|$))\s*/
const ATX_HEADING = /^#{1,6}\s+/
const BULLET_PREFIX = /^[-*•◦▪‣]\s+/
const TERMINAL_PUNCTUATION = /[.!?:;,—–…]$/
const TITLE_BLOCKING_PUNCTUATION = /[.!?,;]$/

type ParsedLine = {
  text: string
  explicitHeading: boolean
  isBullet: boolean
  isQuote: boolean
  precededByBreak: boolean
  followedByDivider: boolean
}

function decodeSlackEntities(text: string): string {
  return text.replace(/&(amp|lt|gt);/g, (_, name: string) => (name === 'amp' ? '&' : name === 'lt' ? '<' : '>'))
}

function unwrapSlackWireTokens(text: string): string {
  return text
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, (_, url: string, label: string) => label.trim() || url)
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/<mailto:([^|>]+)(?:\|([^>]*))?>/g, (_, address: string, label?: string) => label?.trim() || address)
    .replace(/<tel:([^|>]+)(?:\|([^>]*))?>/g, (_, digits: string, label?: string) => label?.trim() || digits)
    .replace(/<#[CG][A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/<#([CG][A-Z0-9]+)>/g, '#$1')
    .replace(/<@[UW][A-Z0-9]+\|([^>]+)>/g, '@$1')
    .replace(/<@([UW][A-Z0-9]+)>/g, '@$1')
    .replace(/<!subteam\^[A-Z0-9]+\|@?([^>]+)>/g, '@$1')
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<!date\^[^|>]+\|([^>]+)>/g, '$1')
    .replace(/<!([^|>]+)\|([^>]+)>/g, '$2')
}

function isWholeBoldLine(line: string): boolean {
  if (/^\*\*(?!\s)(?:(?!\*\*).)+?(?<!\s)\*\*$/.test(line)) return true
  if (/^\*(?!\s)[^*\n]+?(?<!\s)\*$/.test(line)) return true
  if (/^_\*(?!\s)[^*\n]+?(?<!\s)\*_$/.test(line)) return true
  return false
}

function stripInlineFormatting(text: string, expandEmoji: boolean): string {
  // Keep inline code contents and bare URLs literal while stripping surrounding emphasis.
  const preserved: string[] = []
  const stash = (value: string) => {
    const token = `\u0000P${preserved.length}\u0000`
    preserved.push(value)
    return token
  }

  let s = text
    .replace(/```([^`\n]+)```/g, (_, code: string) => stash(code))
    .replace(/`([^`\n]+)`/g, (_, code: string) => stash(code))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, (url) => stash(url))

  for (let pass = 0; pass < 3; pass++) {
    const next = s
      .replace(/(^|[^*\w])\*\*(?!\s)((?:(?!\*\*).)+?)(?<!\s)\*\*(?![*\w])/g, '$1$2')
      .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![*\w])/g, '$1$2')
      .replace(/(^|[^_\w])_(?!\s)([^_\n]+?)(?<!\s)_(?![_\w])/g, '$1$2')
      .replace(/(^|[^~\w])~~(?!\s)((?:(?!~~).)+?)(?<!\s)~~(?![~\w])/g, '$1$2')
      .replace(/(^|[^~\w])~(?!\s)([^~\n]+?)(?<!\s)~(?![~\w])/g, '$1$2')
    if (next === s) break
    s = next
  }

  if (expandEmoji) s = replaceStandardEmojiInText(s)

  return s
    .replace(/\u0000P(\d+)\u0000/g, (_, index: string) => preserved[Number(index)] ?? '')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function truncateExcerpt(text: string, max: number): string {
  if (text.length <= max) return text
  const limit = max - 1
  const slice = text.slice(0, limit)
  const space = slice.lastIndexOf(' ')
  const cut = space >= Math.floor(limit * 0.6) ? slice.slice(0, space) : slice
  const clean = cut.replace(/[\s,;:—–\-·/(.…]+$/, '')
  return (clean || slice.trimEnd()) + '…'
}

function joinLines(lines: readonly ParsedLine[]): string {
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    const current = lines[i]!
    if (i === 0) {
      out = current.text
      continue
    }
    const prev = lines[i - 1]!
    if (TERMINAL_PUNCTUATION.test(prev.text)) {
      out += ' ' + current.text
    } else if (prev.explicitHeading) {
      out += ' — ' + current.text
    } else if (
      (prev.isBullet && current.isBullet) ||
      prev.isQuote !== current.isQuote ||
      current.precededByBreak ||
      current.isBullet
    ) {
      out += ' · ' + current.text
    } else {
      out += ' ' + current.text
    }
  }
  return out
}

function buildPreview(source: string, expandEmoji: boolean, maxChars: number): MessagePreview {
  const normalized = source.replace(/\r\n?/g, '\n')
  const rawLines = normalized.split('\n')
  const parsed: ParsedLine[] = []
  let inFence = false
  let pendingBreak = false

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (FENCE_LINE.test(trimmed)) {
      inFence = !inFence
      if (!inFence) pendingBreak = true
      continue
    }
    if (!trimmed) {
      if (parsed.length > 0) pendingBreak = true
      continue
    }
    if (inFence) {
      const text = trimmed.replace(/[ \t]+/g, ' ')
      if (text) {
        parsed.push({
          text,
          explicitHeading: false,
          isBullet: false,
          isQuote: false,
          precededByBreak: pendingBreak,
          followedByDivider: false,
        })
        pendingBreak = false
      }
      continue
    }

    let line = trimmed
    let isQuote = false
    while (BLOCKQUOTE_PREFIX.test(line)) {
      isQuote = true
      line = line.replace(BLOCKQUOTE_PREFIX, '').trim()
    }
    if (!line) {
      if (parsed.length > 0) pendingBreak = true
      continue
    }

    // Check decorative divider lines before bullet stripping so `- - -` and `* * *` are recognized as dividers.
    const unwrappedForRule = stripInlineFormatting(line, false)
    if (!unwrappedForRule || DECORATIVE_RULE.test(unwrappedForRule)) {
      if (parsed.length > 0) {
        parsed[parsed.length - 1]!.followedByDivider = true
        pendingBreak = true
      }
      continue
    }

    let explicitHeading = false
    let isBullet = false

    if (ATX_HEADING.test(line)) {
      explicitHeading = true
      line = line.replace(ATX_HEADING, '').trim()
    } else if (BULLET_PREFIX.test(line)) {
      isBullet = true
      line = line.replace(BULLET_PREFIX, '').trim()
    }

    if (!isBullet && isWholeBoldLine(line)) {
      explicitHeading = true
    }

    let cleaned = stripInlineFormatting(line, expandEmoji)
    const decorated = DECORATED_HEADING.exec(cleaned)
    if (decorated?.[1]) {
      cleaned = decorated[1].trim()
      explicitHeading = true
    }
    if (!cleaned || DECORATIVE_RULE.test(cleaned)) {
      if (parsed.length > 0) {
        parsed[parsed.length - 1]!.followedByDivider = true
        pendingBreak = true
      }
      continue
    }

    parsed.push({
      text: cleaned,
      explicitHeading: explicitHeading && !isQuote,
      isBullet,
      isQuote,
      precededByBreak: pendingBreak,
      followedByDivider: false,
    })
    pendingBreak = false
  }

  if (parsed.length === 0) {
    const fallback = normalized.replace(/\s+/g, ' ').trim()
    return { excerpt: truncateExcerpt(fallback, maxChars) }
  }

  const first = parsed[0]!
  const hasStructuredTitle =
    parsed.length >= 2 &&
    (first.explicitHeading || first.followedByDivider) &&
    !first.isBullet &&
    !first.isQuote &&
    first.text.length <= MAX_TITLE_CHARS &&
    !TITLE_BLOCKING_PUNCTUATION.test(first.text)

  if (hasStructuredTitle) {
    const cleanTitle = first.text.replace(/:+$/, '').trim() || first.text
    const bodyText = joinLines(parsed.slice(1))
    const separator = first.text.endsWith(':') ? ' ' : ' — '
    return {
      title: cleanTitle,
      body: truncateExcerpt(bodyText, maxChars),
      excerpt: truncateExcerpt(`${first.text}${separator}${bodyText}`, maxChars),
    }
  }

  return { excerpt: truncateExcerpt(joinLines(parsed), maxChars) }
}

/**
 * Turn raw Slack mrkdwn message text into a readable preview for thread headers and reply pickers.
 * Strips mrkdwn syntax, wire tokens, entities, and decorative divider lines without smashing structure.
 */
export function slackMessagePreview(raw: string, maxChars = DEFAULT_MAX_CHARS): MessagePreview {
  const decoded = decodeSlackEntities(unwrapSlackWireTokens(raw))
  return buildPreview(decoded, true, maxChars)
}

/** Single-line readable excerpt of a Slack mrkdwn message. */
export function slackMessageExcerpt(raw: string, maxChars = DEFAULT_MAX_CHARS): string {
  return slackMessagePreview(raw, maxChars).excerpt
}

/** Single-line readable excerpt of Markdown message text (for example, normalized Beeper bodies). */
export function plainMessageExcerpt(markdown: string, maxChars = DEFAULT_MAX_CHARS): string {
  return buildPreview(markdown, false, maxChars).excerpt
}
