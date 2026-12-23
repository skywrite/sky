import { timingSafeEqual } from 'node:crypto'
import { createServer, isIP } from 'node:net'
import type { ActivityFacts, Preferences } from './protocol.ts'

export type Flow = { machine: string; ip: string; port: number; host?: string }
export function endpoint(ip: string, port: number, transport: 'tcp' | 'udp', host?: string) {
  const family = isIP(ip)
  if (!family || !Number.isInteger(port) || port < 1 || port > 65535) return
  return {
    ip: family === 6 ? new URL('http://[' + ip + ']/').hostname.slice(1, -1) : ip,
    port,
    transport,
    host: host?.toLowerCase(),
  }
}
export function decision(settings: Preferences, flow: Flow, version: number) {
  const allowed = permits(settings, flow)
  const facts: ActivityFacts = {
    operation: 'tcp',
    evidence: 'confirmed',
    policyVersion: version,
    permission: settings.paused
      ? 'paused'
      : settings.network === 'restrict'
        ? allowed
          ? 'allowlist match'
          : 'outside allowlist'
        : settings.network,
    endpoint: endpoint(flow.ip, flow.port, 'tcp', flow.host),
  }
  return { allowed, facts }
}
export function destination(value: string) {
  const [ip, port, ...rest] = value.split(':')
  return (
    rest.length === 0 &&
    isIP(ip) === 4 &&
    (port === undefined || (/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535))
  )
}
export function permits(settings: Preferences, flow: Flow) {
  if (settings.paused || settings.network === 'block') return false
  return (
    settings.network === 'observe' ||
    settings.destinations.some((v) => v === flow.ip || v === flow.ip + ':' + flow.port)
  )
}

// A name from the guest's first bytes is a hint for the owner. Only the actual
// destination address and port participate in authorization. Never save payloads.
function hostHint(data: Buffer) {
  try {
    let hint: string | undefined
    if (data[0] === 22 && data[5] === 1) {
      // Record header, handshake header, client version and 32 random bytes.
      let i = 5 + 4 + 2 + 32
      i += 1 + data.readUInt8(i)
      i += 2 + data.readUInt16BE(i)
      i += 1 + data.readUInt8(i)
      const end = Math.min(data.length, i + 2 + data.readUInt16BE(i))
      i += 2
      while (i + 4 <= end) {
        const size = data.readUInt16BE(i + 2)
        if (data.readUInt16BE(i) === 0 && data[i + 6] === 0) {
          hint = data.subarray(i + 9, i + 9 + data.readUInt16BE(i + 7)).toString()
          break
        }
        i += size + 4
      }
    } else hint = /\r\nhost:\s*([a-z0-9.-]+)/i.exec(data.toString('latin1'))?.[1]
    if (hint && /^[a-z0-9.-]{1,253}$/i.test(hint)) return hint
  } catch {
    /* A partial ClientHello has no usable hint. */
  }
  return undefined
}

// SmolVM mediated egress v2. Return undefined only while awaiting more bytes.
export function prelude(data: Buffer, token: Buffer): Flow | undefined {
  if (data.length < 75) return
  if (
    data.subarray(0, 8).toString() !== 'SMOLMEG2' ||
    !timingSafeEqual(data.subarray(8, 40), token) ||
    !data.subarray(56, 72).equals(Buffer.alloc(16))
  )
    throw new Error('Invalid gateway binding')
  const family = data[72]
  if (family !== 4 && family !== 6) throw new Error('Unknown IP family')
  const end = family === 4 ? 79 : 91
  if (data.length < end + 2) return
  const length = data.readUInt16BE(end)
  if (length > 8192 || data.length > end + 2 + length) throw new Error('Invalid prelude length')
  if (data.length < end + 2 + length) return
  const address = data.subarray(75, end)
  return {
    machine: data.subarray(40, 56).toString('hex'),
    port: data.readUInt16BE(73),
    ip: family === 4 ? [...address].join('.') : address.toString('hex').match(/.{4}/g)!.join(':'),
    host: hostHint(data.subarray(end + 2)),
  }
}

export function decider(token: Buffer, decide: (flow: Flow) => Promise<boolean>) {
  const server = createServer((socket) => {
    socket.setTimeout(1800, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let data: Buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      try {
        if (data.length + chunk.length > 8285) throw new Error('Oversized prelude')
        data = Buffer.concat([data, chunk])
        const flow = prelude(data, token)
        if (!flow) return
        socket.pause()
        void decide(flow).then(
          (allow) => socket.end(Buffer.from([allow ? 0 : 1])),
          () => socket.destroy(),
        )
      } catch {
        socket.destroy()
      }
    })
  })
  server.maxConnections = 128
  return server
}
