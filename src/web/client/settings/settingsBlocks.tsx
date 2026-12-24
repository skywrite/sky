/**
 * The settings pages' building blocks: a card, a preference row, a
 * monospace value, and how a refusal from the service is read.
 */

import type { ReactNode } from 'react'

export const UNREACHABLE = "Couldn't reach sky — is the service running?"

/** What went wrong, in the service's words — or null when the answer was fine. */
export async function refusalOf(r: Response | null): Promise<string | null> {
  if (!r) return UNREACHABLE
  if (r.ok) return null
  const body = (await r.json().catch(() => ({}))) as { message?: string }
  return body.message ?? `The service answered ${r.status}.`
}

export function Block({
  head,
  note,
  className,
  children,
}: {
  head?: ReactNode
  note?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={className ? `sky-block ${className}` : 'sky-block'}>
      {head && <div className="sky-block-head">{head}</div>}
      <div className="sky-block-pad">
        {note && <p className="sky-set-note">{note}</p>}
        {children}
      </div>
    </div>
  )
}

export function Row({
  label,
  sub,
  icon,
  children,
  last,
  stacked,
}: {
  label: ReactNode
  sub?: ReactNode
  icon?: ReactNode
  children?: ReactNode
  last?: boolean
  stacked?: boolean
}) {
  return (
    <div className="sky-set-row" data-last={last} data-stacked={stacked || undefined}>
      {icon}
      <div className="sky-set-txt">
        <div className="sky-set-label">{label}</div>
        {sub && <div className="sky-set-sub">{sub}</div>}
      </div>
      {children !== undefined && <div className="sky-set-ctl">{children}</div>}
    </div>
  )
}

export const mono = (text: string) => <span className="sky-set-mono">{text}</span>

export const codePill = (text: string) => <code className="sky-set-path">{text}</code>

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** How long ago, in the words a person would use; the moment as ISO text or epoch milliseconds. */
export function sinceLabel(at: string | number, now = Date.now()): string {
  const ms = now - (typeof at === 'number' ? at : Date.parse(at))
  if (!Number.isFinite(ms) || ms < 60_000) return 'Just now'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${plural(hours, 'hour')} ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? 'Yesterday' : `${days} days ago`
}

/** The two-way switch for boolean preferences across Settings. */
export function OnOff({
  value,
  label,
  disabled,
  onChange,
}: {
  value: boolean
  label: string
  disabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      className="sky-set-switch"
      aria-label={label}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onChange(!value)}
    />
  )
}
