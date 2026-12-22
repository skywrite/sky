import * as path from 'node:path'
import { Lexer, Marked, type Links, type Token } from 'marked'
import { parse as parseHtml } from 'node-html-parser'
import { slackEmojiExtension } from '#lib/emoji/mod.ts'
import { explorerHref } from './explorer/mod.ts'

export interface SummarySource {
  label: string
  href: string
}

export interface SummaryPassage {
  html: string
  sources: SummarySource[]
}

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const CITATION =
  /^(?:slack|email|meeting|chat|recap|journal|day|tracking|github|gdoc|call|video|loom|audio|imessage|notes?|source)(?:\s+\d{1,2}:\d{2})?$/i

/** A source link resolves against the notebook document that contains it. */
export function daySourceHref(href: string, documentPath: string): string | null {
  if (/[\u0000-\u0020\\]/.test(href.replaceAll(' ', ''))) return null
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return href
  if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith('//')) return null
  if (href.startsWith('#')) return `${explorerHref(documentPath)}${href}`
  if (href.startsWith('/explorer/') || href.startsWith('/docs/')) return href
  const split = href.search(/[?#]/)
  const pathname = split < 0 ? href : href.slice(0, split)
  const suffix = split < 0 ? '' : href.slice(split)
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const resolved = path.posix.normalize(
    decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(path.posix.dirname(documentPath), decoded),
  )
  if (resolved === '..' || resolved.startsWith('../')) return null
  return /\.md$/i.test(resolved)
    ? `${explorerHref(resolved)}${suffix}`
    : `/docs/_api/file/${resolved.split('/').map(encodeURIComponent).join('/')}?document=${encodeURIComponent(documentPath)}`
}

const lexer = new Marked().use(slackEmojiExtension())
export const textOf = (text: string) => parseHtml(lexer.parseInline(text, { async: false })).textContent.trim()

export function section(tokens: Token[], name: string): Token[] | null {
  const start = tokens.findIndex(
    (token) => token.type === 'heading' && token.depth === 2 && textOf(token.text).toLowerCase() === name,
  )
  if (start < 0) return null
  let end = start + 1
  while (end < tokens.length) {
    const next = tokens[end]
    if (next.type === 'heading' && next.depth <= 2) break
    end++
  }
  return tokens.slice(start + 1, end).filter((token) => token.type !== 'hr')
}

/** Pull only the prompt's standalone metadata lines out of the prose. */
export function takeLabel(tokens: Token[], label: string, links: Links): string | null {
  const prefix = `${label}:`
  for (const [at, token] of tokens.entries()) {
    if (token.type !== 'paragraph' || !token.raw.includes(label)) continue
    const lines = token.raw.trim().split('\n')
    const index = lines.findIndex((line) => textOf(line).startsWith(prefix))
    if (index < 0) continue
    const [metadata] = lines.splice(index, 1)
    const remaining = new Lexer(lexer.defaults)
    remaining.tokens.links = links
    tokens.splice(at, 1, ...remaining.lex(lines.join('\n')))
    return textOf(metadata).slice(prefix.length).trim() || null
  }
  return null
}

export function passage(tokens: Token[], summaryPath: string, collectSources = true): SummaryPassage {
  const sources: SummarySource[] = []
  const markdown = new Marked({
    renderer: {
      // Saved prose is Markdown, never executable HTML or embedded remote media.
      html: ({ text }) => escapeHtml(text),
      image: ({ text }) => escapeHtml(text),
      link({ href, text, tokens: inline }) {
        const label = textOf(text)
        const resolved = daySourceHref(href, summaryPath)
        const html = inline ? this.parser.parseInline(inline) : escapeHtml(text)
        if (!resolved) return html
        if (collectSources && CITATION.test(label)) {
          if (!sources.some((source) => source.href === resolved)) sources.push({ label, href: resolved })
          return ''
        }
        return `<a href="${escapeHtml(resolved)}" rel="noreferrer">${html}</a>`
      },
      paragraph({ tokens: inline }) {
        const html = this.parser.parseInline(inline).trim()
        return html ? `<p>${html}</p>\n` : ''
      },
    },
  }).use(slackEmojiExtension())
  return { html: markdown.parser(tokens).trim(), sources }
}
