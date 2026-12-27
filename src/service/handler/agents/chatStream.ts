import type { AgentChat } from '#lib/agents/assignments.ts'
import { chatStreamType, type ChatObserver } from '#lib/agents/chatStream.ts'
import { AgentError } from '#lib/agents/host.ts'

export function streamReply(agent: string, requestId: string, run: (observe: ChatObserver) => Promise<AgentChat>) {
  const encoder = new TextEncoder()
  let disconnected = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (event: unknown) => {
        if (!disconnected) controller.enqueue(encoder.encode(JSON.stringify({ agent, requestId, event }) + '\n'))
      }
      // Sending is idempotent and persisted in the guest. Disconnecting drops the preview, not the receipt.
      void run(write)
        .then(
          (report) => write({ type: 'done', report }),
          (error) =>
            write({
              type: 'error',
              message:
                error instanceof AgentError
                  ? error.message.slice(0, 400)
                  : 'The reply was interrupted. Check Chat before retrying.',
            }),
        )
        .finally(() => {
          if (!disconnected) controller.close()
        })
    },
    cancel() {
      disconnected = true
    },
  })
  return new Response(body, {
    headers: { 'content-type': chatStreamType, 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' },
  })
}
