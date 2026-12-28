import { replyChatId } from '#lib/needsResponse/replyChat.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import { hasChatDraft } from '../chat/chatDraft.ts'
import { threadHref } from '../chat/routes.ts'

/** Before the first turn only the browser knows about a draft question. Reuse it for the same source. */
export function replyChatFor(id: string): string {
  const previous = history.state?.reply?.chatId
  const parts = replyChatId.exec(id)
  if (
    parts &&
    typeof previous === 'string' &&
    previous.startsWith(`nr-${parts[1]}-${parts[2]}-`) &&
    hasChatDraft(previous)
  )
    return previous
  return id
}

/** The dialog is transient on Today. Browser Back should restore the exact request, without exposing its ID in the URL. */
export function openReplyChat(item: NeedsResponseItem, chatId: string, navigate: (path: string) => void) {
  history.replaceState({ ...history.state, reply: { id: item.id, version: item.version, chatId } }, '')
  navigate(threadHref(chatId))
  history.replaceState({ ...history.state, fromReply: true }, '')
}

export function returningReply(items: NeedsResponseItem[]): NeedsResponseItem | undefined {
  const reply = history.state?.reply
  if (reply) return items.find((item) => item.id === reply.id && item.version === reply.version)
}

export function forgetReply() {
  if (history.state?.reply) history.replaceState({ ...history.state, reply: undefined }, '')
}
