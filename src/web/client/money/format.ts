import type { MinorAmount, PrivateDeliveryAddress } from '#lib/money/types.ts'

export function checkoutContactLabel(contact: PrivateDeliveryAddress): string {
  return [contact.personName, contact.label, contact.email || 'No email'].join(' · ')
}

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

/** Browser-safe exact integer minor-unit formatter without JS Date or float drift. */
export function formatMoney(
  amount: Pick<MinorAmount, 'currency' | 'minor' | 'precision' | 'network'>,
  options?: { hide?: boolean; showCurrency?: boolean },
): string
export function formatMoney(
  minor: number,
  currency: string,
  options?: { hide?: boolean; showCurrency?: boolean },
): string
export function formatMoney(
  amountOrMinor: Pick<MinorAmount, 'currency' | 'minor' | 'precision' | 'network'> | number,
  currencyOrOptions?: string | { hide?: boolean; showCurrency?: boolean },
  maybeOptions?: { hide?: boolean; showCurrency?: boolean },
): string {
  const amount =
    typeof amountOrMinor === 'number'
      ? { minor: amountOrMinor, currency: typeof currencyOrOptions === 'string' ? currencyOrOptions : 'USD' }
      : amountOrMinor
  const options =
    typeof amountOrMinor === 'number'
      ? (maybeOptions ?? {})
      : typeof currencyOrOptions === 'object'
        ? currencyOrOptions
        : {}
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

/** Parse a human decimal string like "99.50" into exact integer minor units. */
export function parseMoneyInput(input: string, currency = 'USD', precision?: number): number | null {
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

export function minorToInputString(minor: number | null | undefined, currency = 'USD'): string {
  if (minor === null || minor === undefined) return ''
  const precision = precisionOf(currency)
  if (precision === 0) return String(minor)
  const divisor = 10 ** precision
  const whole = Math.floor(Math.abs(minor) / divisor)
  const frac = String(Math.abs(minor) % divisor).padStart(precision, '0')
  return `${minor < 0 ? '-' : ''}${whole}.${frac}`
}

export function shortIsoStamp(iso?: string): string {
  if (!iso) return 'Not yet synced'
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10)
}

export const shortDateTime = shortIsoStamp
