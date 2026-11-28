import type { ReactNode } from 'react'
import { ModelIcon, type ModelIconName } from './models/ModelIcon.tsx'
import './SettingsListRow.css'

export function SettingsListRow({
  label,
  description,
  icon,
  tone,
  value,
  href,
  onOpen,
  ariaLabel,
}: {
  label: string
  description: string
  icon: ModelIconName
  tone?: string
  value?: ReactNode
  href?: string
  onOpen: () => void
  ariaLabel?: string
}) {
  const content = (
    <>
      <span className="sky-task-icon" data-tone={tone}>
        <ModelIcon name={icon} />
      </span>
      <span className="sky-settings-row-copy">
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <span className="sky-settings-row-value">{value}</span>
      <ModelIcon name="right" />
    </>
  )
  return href ? (
    <a
      className="sky-settings-list-row"
      aria-label={ariaLabel}
      href={href}
      onClick={(event) => {
        if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        event.preventDefault()
        onOpen()
      }}
    >
      {content}
    </a>
  ) : (
    <button type="button" className="sky-settings-list-row" aria-label={ariaLabel} onClick={onOpen}>
      {content}
    </button>
  )
}
