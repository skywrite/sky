import type { ConversationMessage } from '../../../service/handler/explorer/conversation.ts'

export interface Turn {
  author: string
  mine: boolean
  /** The author's profile page, when they have one */
  href?: string
  messages: ConversationMessage[]
}

/** `16:42` as minutes; an hour past 24 counts on, as the notebook writes a late night. */
function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number)
  return (hours ?? 0) * 60 + (minutes ?? 0)
}

/**
 * Messages one person sends close together read as one turn: the name once,
 * then each message at its minute. Another person, another date, or a gap of
 * ten minutes starts a new turn.
 */
export function turnsOf(messages: ConversationMessage[], gapMinutes = 10): Turn[] {
  const turns: Turn[] = []
  for (const message of messages) {
    const turn = turns.at(-1)
    const last = turn?.messages.at(-1)
    const gap = last ? minutesOf(message.time) - minutesOf(last.time) : 0
    if (turn && last && turn.author === message.author && last.date === message.date && gap >= 0 && gap < gapMinutes)
      turn.messages.push(message)
    else
      turns.push({
        author: message.author,
        mine: message.mine,
        ...(message.href ? { href: message.href } : {}),
        messages: [message],
      })
  }
  return turns
}
