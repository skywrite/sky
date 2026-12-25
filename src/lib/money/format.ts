import { calendarLocal, instantNow } from '#universal/dates/nbdt/mod.ts'
import type { MinorAmount } from './types.ts'

const FIAT_SYMBOLS: Record<string, string> = {
  USD: '$',
  CAD: 'CA$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
}

const DEFAULT_PRECISION: Record<string, number> = {
  JPY: 0,
  USDC: 6,
  USDT: 6,
  ETH: 8,
  BTC: 8,
}

export function precisionOf(currency: string, explicit?: number): number {
  if (explicit !== undefined) return explicit
  return DEFAULT_PRECISION[currency.toUpperCase()] ?? 2
}

/** Exact integer minor-unit formatter without IEEE-754 float drift. */
export function formatMinor(
  amount: Pick<MinorAmount, 'currency' | 'minor' | 'precision' | 'network'>,
  options: { hide?: boolean; showCurrency?: boolean } = {},
): string {
  if (options.hide) return '••••'
  const currency = amount.currency.toUpperCase()
  const precision = precisionOf(currency, amount.precision)
  const negative = amount.minor < 0
  const abs = Math.abs(Math.trunc(amount.minor))
  const sign = negative ? '-' : ''
  const symbol = FIAT_SYMBOLS[currency]

  if (precision === 0) {
    const whole = abs.toLocaleString('en-US')
    return symbol
      ? `${sign}${symbol}${whole}${options.showCurrency ? ` ${currency}` : ''}`
      : `${sign}${whole} ${currency}`
  }

  const divisor = 10 ** precision
  const whole = Math.floor(abs / divisor).toLocaleString('en-US')
  const rawFrac = String(abs % divisor).padStart(precision, '0')

  if (symbol) {
    return `${sign}${symbol}${whole}.${rawFrac}${options.showCurrency ? ` ${currency}` : ''}`
  }

  const trimmed = rawFrac.replace(/0+$/, '')
  const fracPart = trimmed ? `.${trimmed}` : ''
  const network = amount.network ? ` (${amount.network})` : ''
  return `${sign}${whole}${fracPart} ${currency}${network}`
}

/** Parse a human decimal string like "99.50" into exact integer minor units without floating-point error. */
export function parseMajorToMinor(input: string, currency = 'USD', precision?: number): number | null {
  const cleaned = input.trim().replace(/[$,\s]/g, '')
  if (!cleaned) return null
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(cleaned)
  if (!match) return null
  const decimals = precisionOf(currency, precision)
  const sign = match[1] === '-' ? -1 : 1
  const whole = Number(match[2])
  const fracRaw = match[3] ?? ''
  if (fracRaw.length > decimals) return null
  const frac = fracRaw ? Number(fracRaw.padEnd(decimals, '0')) : 0
  const minor = sign * (whole * 10 ** decimals + frac)
  return Number.isSafeInteger(minor) ? minor : null
}

/** Format an ISO instant string into a short readable date/time without using JS Date. */
export function shortTimestamp(iso?: string, timezone?: string): string {
  if (!iso) return 'Unknown'
  if (timezone && iso.includes('T') && (iso.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(iso))) {
    try {
      const local = calendarLocal(iso, timezone)
      return `${local.date} ${local.time}`
    } catch {
      /* Fall back to ISO prefix. */
    }
  }
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10)
}

/** Resolve the YYYY-MM period key for a timestamp in a profile's stored timezone. */
export function periodMonthOf(iso: string, timezone = 'UTC'): string {
  if (iso.includes('T') && (iso.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(iso))) {
    try {
      return calendarLocal(iso, timezone).date.slice(0, 7)
    } catch {
      /* Fall back to date prefix. */
    }
  }
  return iso.slice(0, 7)
}

/** Allocate a readable YYYY-MM-DD_HHMMSS_Case-Preserved-Summary ID, checking existing IDs case-insensitively. */
export function allocateReadableId(summary: string, existingIds: Iterable<string>, nowIso = instantNow()): string {
  const datePart = nowIso.slice(0, 10)
  const timePart = nowIso.slice(11, 19).replace(/:/g, '') || '000000'
  const slug =
    summary
      .trim()
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'Record'
  const base = `${datePart}_${timePart}_${slug}`
  const taken = new Set<string>()
  for (const id of existingIds) taken.add(id.toLowerCase())
  if (!taken.has(base.toLowerCase())) return base
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base}-${suffix}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`
}
