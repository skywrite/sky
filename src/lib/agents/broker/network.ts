import { timingSafeEqual } from 'node:crypto'
import type { LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { createServer, isIP } from 'node:net'
import { isPublicWebAddress } from '#commands/lib/web/safeWebFetch.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import type { ActivityFacts, Preferences } from './protocol.ts'

export type Flow = { machine: string; ip: string; port: number; host?: string }
export type ParsedDestination = { kind: 'ip' | 'hostname'; host: string; port?: number }
export type HostResolver = (hostname: string, targetIp?: string) => Promise<ReadonlySet<string>>

const reservedSuffix = /\.(?:local|localhost|localdomain|localnet|internal|intranet|lan|home|corp|private|arpa|onion)$/
const DNS_CACHE_TTL_MS = 60_000
const DNS_MIN_REFRESH_MS = 5_000
const DNS_CACHE_MAX = 100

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

export function safeHostname(value: string): boolean {
  return (
    value.length <= 253 &&
    isIP(value) === 0 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) &&
    !reservedSuffix.test(value)
  )
}

export function parseDestination(value: string): ParsedDestination | undefined {
  const [host, rawPort, ...rest] = value.split(':')
  if (rest.length > 0 || !host) return undefined
  let port: number | undefined
  if (rawPort !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(rawPort)) return undefined
    port = Number(rawPort)
    if (port > 65535) return undefined
  }
  if (isIP(host) === 4) return { kind: 'ip', host, port }
  if (safeHostname(host)) return { kind: 'hostname', host, port }
  return undefined
}

export function decision(
  settings: Preferences,
  flow: Flow,
  version: number,
  resolvedHosts?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const allowed = permits(settings, flow, resolvedHosts)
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
  return Boolean(parseDestination(value))
}

/**
 * Evaluate network policy for a mediated TCP flow.
 *
 * Exact IPv4 and IPv4:port entries match destination IP/port directly.
 * Hostname and hostname:port entries require BOTH a matching TLS SNI or HTTP Host hint
 * AND host DNS corroboration (via `resolvedHosts`) that the destination IP currently
 * resolves to that allowlisted public hostname.
 */
export function permits(settings: Preferences, flow: Flow, resolvedHosts?: ReadonlyMap<string, ReadonlySet<string>>) {
  if (settings.paused || settings.network === 'block') return false
  if (settings.network === 'observe') return true
  const normalizedIp = endpoint(flow.ip, flow.port, 'tcp')?.ip ?? flow.ip
  const hint = flow.host?.toLowerCase()
  const validHint = hint && safeHostname(hint) ? hint : undefined
  return settings.destinations.some((entry) => {
    const parsed = parseDestination(entry)
    if (!parsed) return false
    if (parsed.port !== undefined && parsed.port !== flow.port) return false
    if (parsed.kind === 'ip') return parsed.host === normalizedIp
    return validHint === parsed.host && Boolean(resolvedHosts?.get(parsed.host)?.has(normalizedIp))
  })
}

/**
 * Resolve allowlisted public hostnames on the host with a bounded short-TTL cache.
 * Rejects private and special-use addresses to prevent DNS rebinding against local targets.
 *
 * Honest SNI/Host-hint limitations:
 * - Only protocols carrying TLS SNI or a single HTTP Host header in the initial prelude
 *   supply `flow.host`; other TCP protocols require exact IPv4[:port] entries.
 * - SNI/Host hints are guest-supplied claims corroborated (not cryptographically proven)
 *   by host DNS resolution; shared CDN/anycast IPs may host multiple domains or rotate
 *   between guest and host resolvers.
 */
export function createHostResolver(
  lookupHost: (host: string) => Promise<LookupAddress[]> = (host) => lookup(host, { all: true }),
  clock: () => number = epochMillisecondsNow,
): HostResolver {
  const cache = new Map<string, { ips: Set<string>; fetchedAt: number }>()
  return async (hostname, targetIp) => {
    const host = hostname.toLowerCase()
    if (!safeHostname(host)) return new Set()
    const current = clock()
    const cached = cache.get(host)
    const needsRefresh =
      !cached ||
      current - cached.fetchedAt >= DNS_CACHE_TTL_MS ||
      (targetIp !== undefined && !cached.ips.has(targetIp) && current - cached.fetchedAt >= DNS_MIN_REFRESH_MS)
    if (!needsRefresh) return cached.ips
    try {
      const answers = await lookupHost(host)
      const ips = new Set<string>()
      for (const item of answers) {
        if (!isPublicWebAddress(item.address)) continue
        const canonical = endpoint(item.address, 443, 'tcp')?.ip
        if (canonical) ips.add(canonical)
      }
      if (cache.size >= DNS_CACHE_MAX && !cache.has(host)) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(host, { ips, fetchedAt: current })
      return ips
    } catch {
      return new Set()
    }
  }
}

export async function resolveAllowedHosts(
  settings: Preferences,
  flow: Flow,
  resolve: HostResolver,
): Promise<ReadonlyMap<string, ReadonlySet<string>> | undefined> {
  if (settings.paused || settings.network !== 'restrict') return undefined
  if (permits(settings, flow)) return undefined
  const hint = flow.host?.toLowerCase()
  if (!hint || !safeHostname(hint)) return undefined
  const matched = settings.destinations.some((entry) => {
    const parsed = parseDestination(entry)
    return (
      parsed?.kind === 'hostname' && parsed.host === hint && (parsed.port === undefined || parsed.port === flow.port)
    )
  })
  if (!matched) return undefined
  const normalizedIp = endpoint(flow.ip, flow.port, 'tcp')?.ip ?? flow.ip
  const ips = await resolve(hint, normalizedIp)
  return new Map([[hint, ips]])
}

// A name from the guest's first bytes is a hint for the owner and (when matched
// against an allowlisted hostname rule) corroborated against host DNS resolution.
// Never save payloads.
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
    } else {
      const text = data.toString('latin1')
      const matches = text.match(/\r\nhost:\s*([^\r\n]+)/gi)
      if (matches?.length === 1) hint = /\r\nhost:\s*([a-z0-9.-]+)/i.exec(matches[0])?.[1]
    }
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
