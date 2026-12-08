import type { ReactNode } from 'react'
import { ModelIcon, type ModelIconName } from '../models/ModelIcon.tsx'

export function SpeechHero({
  tone,
  icon,
  label,
  title,
  detail,
  children,
}: {
  tone: 'blue' | 'mint' | 'violet' | 'orange'
  icon: ModelIconName
  label: string
  title: string
  detail: string
  children: ReactNode
}) {
  return (
    <article className="sky-speech-hero" data-tone={tone}>
      <header>
        <span className="sky-task-icon" data-tone={tone}>
          <ModelIcon name={icon} />
        </span>
        {label}
      </header>
      <strong>{title}</strong>
      <p>{detail}</p>
      <footer>{children}</footer>
    </article>
  )
}
