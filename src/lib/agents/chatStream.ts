import { z } from 'zod'
import type { AgentChat } from './assignments.ts'

export const chatStreamType = 'application/x-ndjson'
const activity = z.enum([
  'reading',
  'work',
  'folders',
  'history',
  'workspace',
  'day',
  'document',
  'checking',
  'preparing',
  'replying',
  'retrying',
])
const progress = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('activity'), activity }),
  z.strictObject({ type: z.literal('text-delta'), text: z.string().max(6000) }),
  z.strictObject({ type: z.literal('text-reset'), text: z.string().max(6000) }),
])
export type ChatProgress = z.infer<typeof progress>
export type ChatObserver = (update: ChatProgress) => void
const frame = z.strictObject({
  agent: z.string().max(40),
  requestId: z.uuid(),
  event: z.union([
    progress,
    z.strictObject({ type: z.literal('done'), report: z.unknown() }),
    z.strictObject({ type: z.literal('error'), message: z.string().max(400) }),
  ]),
})

// Both hops check identity before showing text. No tool inputs, results or arbitrary event names cross the VM boundary.
export async function readChatStream(
  response: Response,
  agent: string,
  requestId: string,
  observe: ChatObserver,
  validate: (value: unknown) => AgentChat,
) {
  const invalid = 'The agent did not confirm this message. Refresh Chat before retrying.'
  if (!response.ok || !response.body) throw new Error(invalid)
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let length = 0
  let reply = 0
  let done: AgentChat | undefined
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > 4_200_000) throw new Error(invalid)
      buffer += decoder.decode(chunk.value, { stream: true })
      for (;;) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const raw = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (done) throw new Error(invalid)
        const row = frame.safeParse(JSON.parse(raw))
        if (!row.success || row.data.agent !== agent || row.data.requestId !== requestId) throw new Error(invalid)
        const { event } = row.data
        if (event.type === 'error') throw new ChatStreamError(event.message)
        if (event.type === 'done') {
          if (raw.length > 1_001_024) throw new Error(invalid)
          done = validate(event.report)
          if (done.agent !== agent || !done.turns.some((t) => t.requestId === requestId)) throw new Error(invalid)
        } else {
          if (event.type === 'text-delta') reply += event.text.length
          if (event.type === 'text-reset') reply = event.text.length
          if (reply > 6000) throw new Error(invalid)
          observe(event)
        }
      }
      if (buffer.length > 1_001_024) throw new Error(invalid)
    }
    if (!done || buffer + decoder.decode()) throw new Error(invalid)
    return done
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error instanceof ChatStreamError ? error : new Error(invalid)
  }
}

export class ChatStreamError extends Error {}
