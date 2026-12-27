export function formatUsd(value: number): string {
  const abs = Math.abs(value)
  const sign = value < 0 ? '−' : ''
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`
  if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000)}k`
  return `${sign}$${abs.toLocaleString('en-US')}`
}

export function formatUsdExact(value: number): string {
  const sign = value < 0 ? '−' : ''
  const abs = Math.abs(value)
  const hasCents = Math.abs(abs - Math.round(abs)) > 0.001
  return `${sign}$${abs.toLocaleString('en-US', hasCents ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : undefined)}`
}

export function formatNumber(value: number): string {
  return value.toLocaleString('en-US')
}
