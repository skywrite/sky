import * as path from 'node:path'
import { Lexer, type Token } from 'marked'
import Document from '#shared/models/Markdown/Document/mod.ts'

/** Inline references before moving: their labels and relative paths belong to the source file. */
export function moveItemMarkdown(raw: string, content: string, from: string, to: string): string {
  const lexer = new Lexer()
  lexer.tokens.links = Object.fromEntries([...Document.fromMarkdown(content).links].map(([key, link]) => [key, link]))
  return lexer
    .inlineTokens(raw)
    .map(linkRenderer(from, to, false))
    .join('')
}

/** A whole brief keeps its own anchors and reference definitions. Code examples keep their literal paths. */
export function copyDocumentMarkdown(markdown: string, from: string, to: string): string {
  const tokens = Lexer.lex(markdown)
  const render = linkRenderer(from, to, true)
  const body = tokens.map(render).join('').trimEnd()
  const definitions = Object.entries(tokens.links).map(
    ([label, link]) =>
      `[${label}]: <${relativeHref(link.href, from, to, true)}>${link.title ? ` "${link.title.replaceAll('"', '&quot;')}"` : ''}`,
  )
  return [body, definitions.join('\n')].filter(Boolean).join('\n\n')
}

function relativeHref(value: string, from: string, to: string, wholeDocument: boolean): string {
  if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(value)) return value
  const [, file, suffix] = /^([^?#]*)(.*)$/.exec(value)!
  if (wholeDocument && !file) return value
  return path.relative(path.dirname(to), file ? path.resolve(path.dirname(from), file) : from) + suffix
}

function linkRenderer(from: string, to: string, wholeDocument: boolean) {
  const render = (token: Token): string => {
    if (token.type === 'link' || token.type === 'image') {
      const moved = relativeHref(token.href, from, to, wholeDocument)
      if (wholeDocument && !token.raw.includes('](')) return token.raw
      const label = token.type === 'image' ? token.text : (token.tokens?.map(render).join('') ?? token.text)
      const url = moved.replace(/[\s()<>]/g, (character) =>
        encodeURIComponent(character).replace('(', '%28').replace(')', '%29'),
      )
      const title = token.title ? ` "${token.title.replace(/"/g, '&quot;')}"` : ''
      return `${token.type === 'image' ? '!' : ''}[${label}](${url}${title})`
    }
    const children =
      token.type === 'list'
        ? token.items
        : token.type === 'table'
          ? [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens)
          : 'tokens' in token && Array.isArray(token.tokens)
            ? (token.tokens as Token[])
            : []
    if (children.length) {
      let cursor = 0
      let result = ''
      const replace = (raw: string, next: string) => {
        const at = token.raw.indexOf(raw, cursor)
        if (at < 0) return false
        result += token.raw.slice(cursor, at) + next
        cursor = at + raw.length
        return true
      }
      for (const child of children) {
        const next = render(child)
        if (replace(child.raw, next) || !wholeDocument) continue
        // Marked strips list and blockquote prefixes from a multiline child. Keep those prefixes in the parent.
        const lines = child.raw.split('\n')
        const moved = next.split('\n')
        if (moved.length === lines.length) {
          for (const [index, line] of lines.entries()) if (line) replace(line, moved[index])
        }
      }
      return result + token.raw.slice(cursor)
    }
    return token.raw
  }
  return render
}
