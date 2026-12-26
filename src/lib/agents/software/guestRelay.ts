// Standalone unprivileged listener. A disconnected client never cancels dpkg mid-transaction.
import { Buffer } from 'node:buffer'
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'

declare const capability: 'software' | 'broker'
const unix = join(homedir(), '.sky/' + capability + '.sock')
if (lstatSync(unix, { throwIfNoEntry: false })?.isSocket()) unlinkSync(unix)
const maxRequestBodySize = capability === 'software' ? 6144 : 1_048_576
const maxFrameBytes = capability === 'software' ? 8192 : 1_200_000
const maxQueueDepth = capability === 'broker' ? 8 : 0

type QueuedRequest = {
  payload: string
  resolve: (response: Response) => void
  signal: AbortSignal
  onAbort: () => void
}

let active: ((response: Response) => void) | undefined
const queue: QueuedRequest[] = []

function dispatch(item: QueuedRequest) {
  item.signal.removeEventListener('abort', item.onAbort)
  active = item.resolve
  process.stdout.write(item.payload + '\n')
}

const server = Bun.serve({
  unix,
  maxRequestBodySize,
  async fetch(request, listener) {
    if (
      request.method !== 'POST' ||
      new URL(request.url).pathname !== (capability === 'software' ? '/install' : '/request')
    )
      return new Response(null, { status: 404 })
    listener.timeout(request, 0)
    const body = await request.json().catch(() => null)
    const payload = JSON.stringify(body)
    if (Buffer.byteLength(payload) + 1 > maxFrameBytes)
      return new Response('Broker request exceeds maximum size.', { status: 413 })
    if (active && queue.length >= maxQueueDepth)
      return new Response('Another request is running. Retry when it finishes.', { status: 409 })
    return new Promise<Response>((resolve) => {
      const item: QueuedRequest = {
        payload,
        resolve,
        signal: request.signal,
        onAbort() {
          const index = queue.indexOf(item)
          if (index < 0) return
          queue.splice(index, 1)
          resolve(new Response('Request canceled before dispatch.', { status: 499 }))
        },
      }
      if (!active) {
        dispatch(item)
        return
      }
      if (request.signal.aborted) {
        resolve(new Response('Request canceled before dispatch.', { status: 499 }))
        return
      }
      request.signal.addEventListener('abort', item.onAbort, { once: true })
      queue.push(item)
    })
  },
})
chmodSync(unix, 0o600)
const inode = lstatSync(unix).ino
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  active?.(new Response(line, { headers: { 'content-type': 'application/json' } }))
  active = undefined
  const next = queue.shift()
  if (next) dispatch(next)
})
input.on('close', () => {
  active?.(new Response(null, { status: 503 }))
  active = undefined
  while (queue.length) {
    const item = queue.shift()!
    item.signal.removeEventListener('abort', item.onAbort)
    item.resolve(new Response(null, { status: 503 }))
  }
  if (lstatSync(unix, { throwIfNoEntry: false })?.ino === inode) unlinkSync(unix)
  void server.stop(true)
  process.exit(0)
})
process.stdout.write('ready\n')
