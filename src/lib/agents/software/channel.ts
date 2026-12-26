import { readFile } from 'node:fs/promises'
import { guestRelay } from '../relay.ts'
import type { Roots } from '../runtime.ts'

export async function connect<T>(
  binary: string,
  roots: Roots,
  handle: (body: unknown) => Promise<T>,
  closed: () => void,
  connected: () => void,
  capability: 'software' | 'broker' = 'software',
) {
  const script =
    'const capability = ' +
    JSON.stringify(capability) +
    ';\n' +
    (await readFile(new URL('./guestRelay.ts', import.meta.url), 'utf8'))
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
    if (active || chunk.length + buffer.length > (capability === 'software' ? 8192 : 1_200_000)) return stop()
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
    void handle(body).then((result) => {
      active = false
      if (!stopped) child.stdin.write(JSON.stringify(result) + '\n')
    }, stop)
  })
  return { stop }
}
