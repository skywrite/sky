import { readFile } from 'node:fs/promises'
import { guestRelay } from '../relay.ts'
import type { Roots } from '../runtime.ts'
import type { Receipt } from './policy.ts'

export async function connect(
  binary: string,
  roots: Roots,
  install: (body: unknown) => Promise<Receipt>,
  closed: () => void,
  connected: () => void,
) {
  const script = await readFile(new URL('./guestRelay.ts', import.meta.url), 'utf8')
  const child = guestRelay(binary, roots, script)
  let ready = false
  let stopped = false
  let active = false
  let buffer = Buffer.alloc(0)
  const timer = setTimeout(() => stop(), 20_000)
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    child.stdin.end()
    setTimeout(() => {
      if (child.exitCode === null) child.kill()
    }, 2000).unref()
    closed()
  }
  child.once('exit', stop)
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stderr.resume()
  // Treat even the relay itself as untrusted. One short frame at a time, no guest-selected
  // operation, registration, path, owner permissions or job identifier.
  child.stdout.on('data', (chunk: Buffer) => {
    if (stopped) return
    if (active || chunk.length + buffer.length > 8192) return stop()
    buffer = Buffer.concat([buffer, chunk])
    const end = buffer.indexOf(10)
    if (end < 0) return
    if (end !== buffer.length - 1) return stop()
    const line = buffer.subarray(0, end).toString('utf8')
    buffer = Buffer.alloc(0)
    if (!ready) {
      if (line !== 'ready') return stop()
      ready = true
      clearTimeout(timer)
      connected()
      return
    }
    let body: unknown
    try {
      body = JSON.parse(line)
    } catch {
      return stop()
    }
    active = true
    void install(body).then((result) => {
      active = false
      if (!stopped && !child.stdin.write(JSON.stringify(result) + '\n')) stop()
    }, stop)
  })
  return { stop }
}
