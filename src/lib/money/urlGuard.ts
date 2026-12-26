import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { getDomain } from 'tldts'
import { isPublicWebAddress, safeWebUrl } from '#commands/lib/web/safeWebFetch.ts'
import type { AgentMoneyGrant } from './types.ts'

export interface ResolvedHostAddress {
  address: string
  family: number
}

export type HostResolver = (hostname: string) => Promise<ResolvedHostAddress[]>

/** Typed guard error whose message is strictly safe for user- and agent-visible surfaces. */
export class CheckoutGuardError extends Error {
  constructor(readonly safeMessage: string) {
    super(safeMessage)
    this.name = 'CheckoutGuardError'
  }
}

/**
 * Validate a public HTTPS domain URL on the standard port with no credentials,
 * raw IP literals, or private/local hostnames.
 */
export function validatePublicHttpsUrl(rawUrl: string | undefined): URL | null {
  if (!rawUrl) return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = safeWebUrl(trimmed)
    if (parsed.protocol !== 'https:') return null
    const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!host || isIP(host)) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Normalize an owner-configured merchant domain (bare host, `*.host`, or `https://host/...`)
 * to a verified public hostname. Rejects non-HTTPS URLs, IP literals, private/local suffixes,
 * and bare public or private multi-tenant suffixes (e.g. `com`, `co.uk`, `myshopify.com`).
 */
export function normalizeAllowedDomain(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || /\s/.test(trimmed)) return null
  const withoutWildcard = trimmed.startsWith('*.') ? trimmed.slice(2) : trimmed
  if (!withoutWildcard || withoutWildcard.startsWith('.')) return null
  const candidate = withoutWildcard.includes('://')
    ? withoutWildcard
    : `https://${withoutWildcard.replace(/^\/+|\/+$/g, '')}`
  let parsed: URL
  try {
    parsed = safeWebUrl(candidate)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase()
  if (!host || isIP(host)) return null
  // Reject bare eTLDs and shared multi-tenant private suffixes (e.g. myshopify.com, github.io).
  if (getDomain(host, { allowPrivateDomains: true }) === null) return null
  return host
}

/** True when `hostname` equals `allowedDomain` or is a strict subdomain of it. */
export function hostnameMatchesAllowedDomain(hostname: string, allowedDomain: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  const allowed = normalizeAllowedDomain(allowedDomain)
  if (!host || !allowed) return false
  return host === allowed || host.endsWith(`.${allowed}`)
}

/**
 * Match a checkout hostname against an allowed-domain list.
 * Loopback literals (`127.0.0.1` / `localhost`) are only matched when `allowLoopback` is explicitly true
 * for isolated tests AND explicitly listed in `allowedDomains`.
 */
export function matchesAllowedCheckoutHost(
  hostname: string,
  allowedDomains: readonly string[],
  allowLoopback = false,
): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  return allowedDomains.some((entry) => {
    const clean = entry.trim().toLowerCase().replace(/\.$/, '')
    if (allowLoopback && (clean === '127.0.0.1' || clean === 'localhost')) {
      return host === clean
    }
    return hostnameMatchesAllowedDomain(host, entry)
  })
}

/**
 * Split a grant's configured seller allowlists into display seller names and verified merchant domains.
 * Supports explicit `allowedSellerDomains` as well as domain entries entered directly in `allowedSellers`.
 */
export function extractGrantAllowedDomains(grant: Pick<AgentMoneyGrant, 'allowedSellers' | 'allowedSellerDomains'>): {
  sellerNames: string[]
  sellerDomains: string[]
  allowedDomains: string[]
} {
  const sellerNames: string[] = []
  const sellerDomains: string[] = []
  const seenDomains = new Set<string>()

  for (const raw of grant.allowedSellers) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const asDomain = normalizeAllowedDomain(trimmed)
    if (asDomain) {
      if (!seenDomains.has(asDomain)) {
        seenDomains.add(asDomain)
        sellerDomains.push(asDomain)
      }
    } else {
      sellerNames.push(trimmed.toLowerCase())
    }
  }

  for (const raw of grant.allowedSellerDomains ?? []) {
    const asDomain = normalizeAllowedDomain(raw)
    if (asDomain && !seenDomains.has(asDomain)) {
      seenDomains.add(asDomain)
    }
  }

  return {
    sellerNames,
    sellerDomains,
    allowedDomains: [...seenDomains],
  }
}

function localInterfaceAddresses(): Set<string> {
  const local = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    if (!entries) continue
    for (const entry of entries) {
      if (entry.address) local.add(entry.address)
    }
  }
  return local
}

/**
 * Resolve a checkout hostname and require EVERY returned IP to be a public internet address
 * outside local network interfaces, returning a pinned public IPv4 address for Chromium's resolver rules.
 */
export async function resolvePublicCheckoutHost(
  hostname: string,
  resolveHost: HostResolver = (host) => lookup(host, { all: true }),
): Promise<string> {
  const host = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
  const local = localInterfaceAddresses()
  const ipFamily = isIP(host)
  if (ipFamily) {
    if (ipFamily !== 4 || !isPublicWebAddress(host) || local.has(host)) {
      throw new CheckoutGuardError(
        'Checkout destination must be a public internet address. No card details were entered.',
      )
    }
    return host
  }

  let candidates: ResolvedHostAddress[]
  try {
    candidates = await resolveHost(host)
  } catch {
    throw new CheckoutGuardError(
      'Could not verify the store domain address before opening checkout. No card details were entered.',
    )
  }

  if (
    !candidates.length ||
    candidates.some((entry) => !isPublicWebAddress(entry.address) || local.has(entry.address))
  ) {
    throw new CheckoutGuardError(
      'Checkout destination resolved to a private or non-public address. No card details were entered.',
    )
  }

  const ipv4 = candidates.find((entry) => isIP(entry.address) === 4)
  if (!ipv4) {
    throw new CheckoutGuardError(
      'Could not verify a public IPv4 address for the store domain. No card details were entered.',
    )
  }
  return ipv4.address
}
