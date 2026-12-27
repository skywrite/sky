import { simulateReadableStream } from 'ai'
import type { MockLanguageModelV4 } from 'ai/test'

type Step = Awaited<ReturnType<MockLanguageModelV4['doStream']>>
type Part = Step['stream'] extends ReadableStream<infer P> ? P : never

// Exercise the real SDK tool loop. An action and the acknowledgment are separate model steps.
export function chatStep(reply: string | { name: string; input: unknown }, pause?: Promise<void>): Step {
  const parts: Part[] =
    typeof reply === 'string'
      ? [
          { type: 'text-start', id: 'answer' },
          { type: 'text-delta', id: 'answer', delta: reply.slice(0, 8) },
          { type: 'text-delta', id: 'answer', delta: reply.slice(8) },
          { type: 'text-end', id: 'answer' },
        ]
      : [
          {
            type: 'tool-call',
            toolName: reply.name,
            toolCallId: 'check-' + reply.name,
            input: JSON.stringify(reply.input),
          },
        ]
  const unified = typeof reply === 'string' ? 'stop' : 'tool-calls'
  const stream = simulateReadableStream<Part>({
    initialDelayInMs: 0,
    chunkDelayInMs: 0,
    chunks: [
      { type: 'stream-start', warnings: [] },
      ...parts,
      {
        type: 'finish',
        finishReason: { unified, raw: unified },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      },
    ],
  })
  if (!pause) return { stream }
  let deltas = 0
  return {
    stream: stream.pipeThrough(
      new TransformStream<Part, Part>({
        async transform(part, controller) {
          if (part.type === 'text-delta' && deltas++ > 0) await pause
          controller.enqueue(part)
        },
      }),
    ),
  }
}
