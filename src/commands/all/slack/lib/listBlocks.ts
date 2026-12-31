import type { ChatPostMessageArguments } from '@slack/web-api'
import { Lexer, marked, type Token, type Tokens } from 'marked'
import { SendError } from '#lib/messaging/permissions.ts'
import { mentionSlot, slackMentionTemplate, type SlackMention } from '#lib/messaging/slackMentions.ts'

type Block = Extract<ChatPostMessageArguments, { blocks: unknown }>['blocks'][number]
type RichText = Extract<Block, { type: 'rich_text' }>
type Part = RichText['elements'][number]
// The pinned SDK predates Slack's offset field for continuing an ordered list.
type List = Extract<Part, { type: 'rich_text_list' }> & { offset?: number }
type Inline = Extract<Part, { type: 'rich_text_section' }>['elements'][number]
type Style = Inline['style']

const marks: Record<string, keyof NonNullable<Style>> = { strong: 'bold', heading: 'bold', em: 'italic', del: 'strike' }

// Slack's mrkdwn understands user IDs but displays Markdown list markers literally.
// Keep the whole message in one native rich text block so mentions can also appear inside items.
export function slackListBlocks(text: string, mentions: SlackMention[]) {
  const source = slackMentionTemplate(text, mentions)
  const tokens = marked.lexer(source.trim())
  if (!tokens.some((token) => token.type === 'list')) return undefined

  const parts: (Part | List)[] = []
  const seen: string[] = []
  function inline(tokens: Token[], style?: Style): Inline[] {
    const elements: Inline[] = []
    const format = style ? { style } : {}
    for (const token of tokens) {
      if (token.type === 'text' && !token.tokens) {
        // Only reviewed slots in prose can become user elements. Never parse Slack control
        // sequences from the rendered text, which can also contain literal IDs in code or links.
        for (const [index, value] of token.text.split(mentionSlot).entries()) {
          if (!value) continue
          if (index % 2 === 0) {
            elements.push({ type: 'text', text: value, ...format })
            continue
          }
          const { selected, token: spelling } = mentions[Number(value)]!
          if (!selected) throw new SendError('Review the Slack mentions again. Nothing was sent.')
          seen.push(value)
          if (selected === 'text') elements.push({ type: 'text', text: spelling, ...format })
          else elements.push({ type: 'user', user_id: selected.id })
        }
      } else if (token.type === 'codespan' || token.type === 'code') {
        elements.push({ type: 'text', text: token.text, style: { ...style, code: true } })
      } else if (token.type === 'link' && /^(?:https?:\/\/|mailto:)/i.test(token.href) && !/[|<>]/.test(token.href)) {
        elements.push({ type: 'link', url: token.href, text: token.text || token.href, ...format })
      } else if ('tokens' in token && token.tokens && token.type !== 'link' && token.type !== 'image') {
        const mark = marks[token.type]
        elements.push(...inline(token.tokens, mark ? { ...style, [mark]: true } : style))
      } else {
        const text = token.type === 'br' ? '\n' : token.type === 'escape' ? token.text : token.raw
        elements.push({ type: 'text', text, ...format })
      }
    }
    return elements
  }

  // Slack represents nesting as adjacent lists. Resume a numbered parent after its children
  // with the offset of the next item, even when the Markdown uses "1." on every line.
  function list(token: Tokens.List, indent: number) {
    let run: List | undefined
    for (const [index, item] of token.items.entries()) {
      const nested = item.tokens.findIndex((child) => child.type === 'list')
      const elements = inline(nested < 0 ? item.tokens : item.tokens.slice(0, nested))
      if (item.task) elements.unshift({ type: 'text', text: item.checked ? '[x] ' : '[ ] ' })
      if (elements.length) {
        if (!run) {
          const offset = (token.start || 1) - 1 + index
          run = {
            type: 'rich_text_list',
            style: token.ordered ? 'ordered' : 'bullet',
            ...(indent && { indent }),
            ...(token.ordered && offset && { offset }),
            elements: [],
          }
          parts.push(run)
        }
        run.elements.push({ type: 'rich_text_section', elements })
      }
      if (nested >= 0) {
        blocks(item.tokens.slice(nested), indent + 1)
        run = undefined
      }
    }
  }

  function blocks(tokens: Token[], indent: number) {
    for (const token of tokens) {
      if (token.type === 'space') continue
      if (token.type === 'list') {
        list(token as Tokens.List, indent)
      } else if (token.type === 'code') {
        parts.push({ type: 'rich_text_preformatted', elements: [{ type: 'text', text: token.text }] })
      } else if (token.type === 'blockquote') {
        parts.push({ type: 'rich_text_quote', elements: inline(Lexer.lexInline(token.text)) })
      } else {
        parts.push({ type: 'rich_text_section', elements: inline([token]) })
      }
    }
  }

  blocks(tokens, 0)
  if (seen.join() !== [...source.matchAll(mentionSlot)].map((match) => match[1]).join())
    throw new SendError(
      'A Slack mention was hidden by formatting. Edit the draft and review it again. Nothing was sent.',
    )
  return [{ type: 'rich_text', elements: parts }] satisfies RichText[]
}
