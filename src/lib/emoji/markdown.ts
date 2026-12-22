/**
 * Marked inline extension and text helper for Slack emoji shortcodes
 * (`:wave:`, `:wave::skin-tone-3:`, `:parrot-wave:`).
 *
 * Running at Marked's inline tokenizer level guarantees code spans, code
 * fences, URLs, link hrefs, raw HTML, and backslash-escaped colons (`\:wave:`)
 * are never touched, while custom emoji names with underscores (`:_party_:`)
 * resolve before CommonMark emphasis can split them.
 */

import type { MarkedExtension, Token, Tokens } from 'marked'
import { type EmojiResolver, type ResolvedSlackEmoji, VALID_EMOJI_NAME } from './slackStore.ts'
import { resolveStandardEmoji } from './standard.ts'

const EMOJI_TOKEN_RE = /^:([a-zA-Z0-9_+-]{1,100}):(?::skin-tone-([2-6]):)?(?::skin-tone-([2-6]):)?/
const WORD_CHAR = /[A-Za-z0-9_]/
const TRAILING_WORD_CHAR = /[A-Za-z0-9_]$/

export interface SlackEmojiToken extends Tokens.Generic {
  type: 'slackEmoji'
  raw: string
  /** Plain-text fallback: Unicode character for standard emojis, `:name:` for custom image emojis. */
  text: string
  emoji: ResolvedSlackEmoji
}

export interface SlackEmojiExtensionOptions {
  /** Override HTML rendering for custom image emojis (e.g. `file://` sources during PDF export). */
  renderImage?: (emoji: Extract<ResolvedSlackEmoji, { kind: 'image' }>) => string
}

/** Synchronous resolver for standard Unicode Slack emojis only (no network or disk I/O). */
export const standardEmojiResolver: EmojiResolver = {
  resolve(name, skinTones) {
    const key = name.toLowerCase()
    if (!VALID_EMOJI_NAME.test(key)) return null
    const match = resolveStandardEmoji(key, skinTones)
    return match ? { kind: 'unicode', name: key, unicode: match.unicode, usedSkinTones: match.usedSkinTones } : null
  },
}

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function renderEmojiImageHtml(emoji: Extract<ResolvedSlackEmoji, { kind: 'image' }>): string {
  const label = `:${escapeHtml(emoji.name)}:`
  return `<img class="sky-emoji" src="${escapeHtml(emoji.src)}" alt="${label}" title="${label}" loading="lazy" decoding="async">`
}

/**
 * Strip `slackEmoji` tokens inside Markdown image alt tokens back to plain text.
 * Marked's default `image` renderer evaluates `image.tokens` through `parseInline`,
 * which would otherwise inject `<img>` markup inside `alt="..."`.
 */
function flattenEmojiTokens(tokens: Token[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'slackEmoji') {
      const emojiToken = token as SlackEmojiToken
      tokens[i] = { type: 'text', raw: emojiToken.raw, text: emojiToken.text, escaped: false }
    } else if ('tokens' in token && Array.isArray(token.tokens)) {
      flattenEmojiTokens(token.tokens as Token[])
    }
  }
}

export function slackEmojiExtension(
  resolver: EmojiResolver = standardEmojiResolver,
  options: SlackEmojiExtensionOptions = {},
): MarkedExtension {
  const renderImage = options.renderImage ?? renderEmojiImageHtml
  return {
    extensions: [
      {
        name: 'slackEmoji',
        level: 'inline',
        start(src: string) {
          let index = src.indexOf(':')
          while (index !== -1) {
            if (index === 0 || !WORD_CHAR.test(src[index - 1]!)) return index
            index = src.indexOf(':', index + 1)
          }
          return -1
        },
        tokenizer(src: string, tokens: Token[]): SlackEmojiToken | undefined {
          const prev = tokens.at(-1)?.raw
          if (prev && TRAILING_WORD_CHAR.test(prev)) return undefined

          const match = EMOJI_TOKEN_RE.exec(src)
          if (!match) return undefined

          const rawName = match[1]!
          const name = rawName.toLowerCase()
          const tones = [match[2], match[3]].filter((tone): tone is string => tone !== undefined)
          const resolved = resolver.resolve(name, tones)
          if (!resolved) {
            const baseLength = rawName.length + 2
            const afterBase = src[baseLength]
            if (!afterBase || !WORD_CHAR.test(afterBase)) resolver.onUnknown?.(name)
            return undefined
          }

          let raw = `:${rawName}:`
          if (resolved.usedSkinTones >= 1 && match[2]) raw += `:skin-tone-${match[2]}:`
          if (resolved.usedSkinTones >= 2 && match[3]) raw += `:skin-tone-${match[3]}:`

          const after = src[raw.length]
          if (after && WORD_CHAR.test(after)) return undefined

          return {
            type: 'slackEmoji',
            raw,
            text: resolved.kind === 'unicode' ? resolved.unicode : raw,
            emoji: resolved,
          }
        },
        renderer(token) {
          const emojiToken = token as SlackEmojiToken
          if (emojiToken.emoji.kind === 'unicode') return emojiToken.emoji.unicode
          return renderImage(emojiToken.emoji)
        },
      },
    ],
    walkTokens(token) {
      if (token.type === 'image' && 'tokens' in token && Array.isArray(token.tokens)) {
        flattenEmojiTokens(token.tokens as Token[])
      }
    },
  }
}

/**
 * Replace standard (or resolved Unicode) Slack emoji shortcodes in a plain prose string.
 * Respects word boundaries so CLI commands (`sky ai:chat:run`) and times (`12:100:00`) stay intact.
 */
export function replaceStandardEmojiInText(text: string, resolver: EmojiResolver = standardEmojiResolver): string {
  if (!text.includes(':')) return text
  let out = ''
  let cursor = 0
  while (cursor < text.length) {
    const colon = text.indexOf(':', cursor)
    if (colon === -1) {
      out += text.slice(cursor)
      break
    }
    if (colon > 0 && WORD_CHAR.test(text[colon - 1]!)) {
      out += text.slice(cursor, colon + 1)
      cursor = colon + 1
      continue
    }
    const slice = text.slice(colon)
    const match = EMOJI_TOKEN_RE.exec(slice)
    if (!match) {
      out += text.slice(cursor, colon + 1)
      cursor = colon + 1
      continue
    }
    const rawName = match[1]!
    const tones = [match[2], match[3]].filter((tone): tone is string => tone !== undefined)
    const resolved = resolver.resolve(rawName, tones)
    if (!resolved || resolved.kind !== 'unicode') {
      out += text.slice(cursor, colon + 1)
      cursor = colon + 1
      continue
    }
    let raw = `:${rawName}:`
    if (resolved.usedSkinTones >= 1 && match[2]) raw += `:skin-tone-${match[2]}:`
    if (resolved.usedSkinTones >= 2 && match[3]) raw += `:skin-tone-${match[3]}:`
    const after = text[colon + raw.length]
    if (after && WORD_CHAR.test(after)) {
      out += text.slice(cursor, colon + 1)
      cursor = colon + 1
      continue
    }
    out += text.slice(cursor, colon) + resolved.unicode
    cursor = colon + raw.length
  }
  return out
}
