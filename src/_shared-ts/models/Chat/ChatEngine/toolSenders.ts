import type { ModelMessage } from 'ai'

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

/** Only structured authors can disambiguate a name. Quoted text and tool inputs can mention anyone. */
export function toolSenders(messages: readonly ModelMessage[]): string[] {
  const names = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value === 'string' && /\S\s+\S/.test(value)) names.add(value.trim())
  }
  for (const message of messages) {
    if (message?.role !== 'tool' || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (part?.type !== 'tool-result' || part.output?.type !== 'json') continue
      const result = part.output.value
      if (!isRecord(result)) continue
      if (part.toolName === 'read_image') {
        // A batch can fail partially. Only successful images contribute dialogue.
        if (result.success !== true && !rows(result.images).some((image) => image.success === true)) continue
        for (const line of rows(result.dialogue)) add(line.sender)
      } else if (part.toolName === 'read_file') {
        if (result.success !== true || result.kind !== 'image' || !isRecord(result.reading)) continue
        for (const line of rows(result.reading.messages)) add(line.sender)
      } else if (['slack_read_thread', 'slack_read_dm', 'slack_read_channel'].includes(part.toolName)) {
        if (result.success === false) continue
        for (const root of rows(result.messages)) {
          add(root.author)
          for (const reply of rows(root.replies)) add(reply.author)
        }
      }
    }
  }
  return [...names]
}
