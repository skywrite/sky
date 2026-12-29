import { z } from 'zod'
import { replyBackground, replyBackgroundPrefix, replyChatId, type ReplySource } from '#lib/needsResponse/replyChat.ts'
import { DraftVersionSchema } from '#lib/writingVoice/draftTypes.ts'
import type { ResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import { conversationKey } from '#shared/models/Chat/document/history.ts'

// Only the read-only fields belong on the card, even if a snapshot contains other draft or delivery data.
const sourceSchema = z.object({
  sender: z.string(),
  source: z.string(),
  topic: z.string().optional(),
  conversation: z.object({
    prior: z.string(),
    messages: z.array(
      z.object({ from: z.string(), time: z.string(), body: z.string(), requested: z.boolean().optional() }),
    ),
  }),
  recommendation: z.object({ take: z.string(), reason: z.string(), meaning: z.string() }).optional(),
  picked: z.string().optional(),
  draft: DraftVersionSchema.pick({ version: true, text: true, author: true, direction: true }),
})

/** ChatSession.queueContext bounds each block to 20,000 characters. */
export function replyContextBlocks(source: ReplySource): string[] {
  const background = replyBackground(source)
  const blocks: string[] = []
  for (let i = 0; i < background.length; i += 20_000) blocks.push(background.slice(i, i + 20_000))
  return blocks
}

/** Before the card had its own field, Chat queued it in blocks ahead of the first question. */
function fromBackground(blocks: string[]): ReplySource | undefined {
  const start = blocks.findIndex((block) => block.startsWith(replyBackgroundPrefix))
  if (start < 0) return
  // The final block may also contain reference data and the owner's question, separated by newlines.
  const [json] = blocks.slice(start).join('').slice(replyBackgroundPrefix.length).split('\n', 1)
  if (!json) return
  try {
    return sourceSchema.safeParse(JSON.parse(json)).data
  } catch {
    return undefined
  }
}

export function restoredReplySource({ recovery, state }: ResumeSession, snapshotId?: string): ReplySource | undefined {
  const stored = recovery?.host?.replySource
  if (stored !== undefined) {
    // A filed chat may have been edited or replaced since this log was written.
    if (!snapshotId && recovery?.historyKey !== conversationKey(state.conversation)) return
    const source = sourceSchema.safeParse(stored).data
    if (source) return source
  }
  // Only inspect the opening context of a Needs Response chat. Later messages can quote other replies.
  if (!snapshotId || !replyChatId.test(snapshotId)) return
  const opening: string[] = []
  for (const message of state.modelMessages ?? []) {
    if (message?.role !== 'user') break
    const content = message.content
    const first = Array.isArray(content) ? content[0] : undefined
    if (typeof content === 'string') opening.push(content)
    else if (first?.type === 'text' && typeof first.text === 'string') opening.push(first.text)
  }
  return fromBackground(opening) ?? fromBackground(state.pendingContext ?? [])
}
