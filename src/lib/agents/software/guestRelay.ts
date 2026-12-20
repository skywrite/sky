// Standalone unprivileged listener. A disconnected client never cancels dpkg mid-transaction.
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'

declare const capability: 'software' | 'broker'
const unix = join(homedir(), '.sky/' + capability + '.sock')
if (lstatSync(unix, { throwIfNoEntry: false })?.isSocket()) unlinkSync(unix)
let pending: ((response: Response) => void) | undefined
const server = Bun.serve({
  unix,
  maxRequestBodySize: capability === 'software' ? 6144 : 60000,
  async fetch(request, listener) {
    if (
      request.method !== 'POST' ||
      new URL(request.url).pathname !== (capability === 'software' ? '/install' : '/request')
    )
      return new Response(null, { status: 404 })
    listener.timeout(request, 0)
    const body = await request.json().catch(() => null)
    if (pending) return new Response('Another request is running. Retry when it finishes.', { status: 409 })
    return new Promise<Response>((resolve) => {
      pending = resolve
      process.stdout.write(JSON.stringify(body) + '\n')
    })
  },
})
chmodSync(unix, 0o600)
const inode = lstatSync(unix).ino
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  pending?.(new Response(line, { headers: { 'content-type': 'application/json' } }))
  pending = undefined
})
input.on('close', () => {
  if (lstatSync(unix, { throwIfNoEntry: false })?.ino === inode) unlinkSync(unix)
  void server.stop(true)
  process.exit(0)
})
process.stdout.write('ready\n')
