// Standalone program run with Bun as the guest's unprivileged sky user. Only its standard
// streams cross the VM boundary. Never evaluate code or import an app module from the guest.
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import type { ModelFailure } from './rejection.ts'

declare const codexChannel: boolean
const unix = join(
  homedir(),
  typeof codexChannel !== 'undefined' && codexChannel ? '.sky/codex.sock' : '.sky/inference.sock',
)
const pending = new Map<
  number,
  {
    resolve: (response: ResponseInit) => void
    body: ReadableStreamDefaultController<Uint8Array>
  }
>()
let next = 0
const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + '\n')
if (lstatSync(unix, { throwIfNoEntry: false })?.isSocket()) unlinkSync(unix)

// This standalone relay cannot import runtime helpers. Match the host error format
// even when no request could be sent over the channel.
function refuse(busy: boolean) {
  const problem: ModelFailure = {
    code: 'MODEL_REQUEST_REJECTED',
    component: 'parent.inference',
    rule: busy ? 'busy' : 'endpoint',
    field: busy ? 'request' : 'endpoint',
    status: busy ? 429 : 400,
    retryable: busy,
  }
  const message = busy ? 'The shared model connection is busy. Retry shortly.' : 'Supply a shared model endpoint.'
  return Response.json(
    { error: { ...problem, message } },
    {
      status: problem.status,
      headers: { 'x-sky-model-failure': JSON.stringify(problem) },
    },
  )
}

const server = Bun.serve({
  unix,
  maxRequestBodySize: 24 * 1024 * 1024,
  async fetch(request, listener) {
    listener.timeout(request, 0)
    if (request.method !== 'POST') return new Response('Use POST.', { status: 405 })
    const url = request.headers.get('x-sky-endpoint')
    if (!url) return refuse(false)
    if (pending.size >= 6) return refuse(true)
    const data = Buffer.from(await request.arrayBuffer()).toString('base64')
    request.signal.throwIfAborted()
    // Other uploads can finish while this body is read. A seventh frame would close the whole channel.
    if (pending.size >= 6) return refuse(true)
    const id = ++next
    const cancel = () => {
      if (pending.delete(id)) send({ id, cancel: true })
    }
    request.signal.addEventListener('abort', cancel, { once: true })
    return new Promise<Response>((resolve) => {
      const stream = new ReadableStream<Uint8Array>({
        start(body) {
          pending.set(id, { resolve: (response) => resolve(new Response(stream, response)), body })
        },
        cancel,
      })
      send({
        id,
        url,
        type: request.headers.get('content-type') ?? '',
        beta: request.headers.get('anthropic-beta') ?? '',
        data,
      })
    })
  },
})
chmodSync(unix, 0o600)
const inode = lstatSync(unix).ino
send({ ready: true })
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const { id, status, headers, data, end, error } = JSON.parse(line)
  const call = pending.get(id)
  if (!call) return
  if (status) call.resolve({ status, headers })
  if (data) call.body.enqueue(Buffer.from(data, 'base64'))
  if (end || error) {
    pending.delete(id)
    if (error) call.body.error(new Error('The shared model connection closed.'))
    else call.body.close()
  }
})
input.on('close', () => {
  if (lstatSync(unix, { throwIfNoEntry: false })?.ino === inode) unlinkSync(unix)
  void server.stop(true)
  process.exit(0)
})
