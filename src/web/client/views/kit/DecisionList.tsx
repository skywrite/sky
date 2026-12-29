import { Badge } from '@mantine/core'
import { useState } from 'react'
import { useSkyView } from './context.ts'

export interface DecisionChoiceOption {
  value: string
  label: string
  tone?: 'default' | 'positive' | 'negative' | 'warning'
}

export interface DecisionListItem {
  id: string
  title: string
  subtitle?: string
  price?: string
  owner?: string
  flag?: string
  photoId?: string
  meta?: string
}

export interface DecisionListProps {
  items: readonly DecisionListItem[]
  choices?: Record<string, string | undefined>
  onChange?: (id: string, value: string | undefined) => void
  options?: readonly DecisionChoiceOption[]
}

const DEFAULT_OPTIONS: readonly DecisionChoiceOption[] = [
  { value: 'approve', label: 'Approve', tone: 'positive' },
  { value: 'research', label: 'Research' },
  { value: 'pass', label: 'Pass', tone: 'negative' },
]

export function DecisionList({ items, choices, onChange, options = DEFAULT_OPTIONS }: DecisionListProps) {
  const { photos } = useSkyView()
  const [localChoices, setLocalChoices] = useState<Record<string, string | undefined>>({})
  const resolvedChoices = choices ?? localChoices
  const handleSelect = (id: string, next: string | undefined) => {
    if (onChange) {
      onChange(id, next)
    } else {
      setLocalChoices((prev) => ({ ...prev, [id]: next }))
    }
  }
  return (
    <div className="sky-vk-dlist">
      {(items ?? []).map((item) => {
        const picked = resolvedChoices[item.id]
        const photo = item.photoId ? photos[item.photoId] : undefined
        return (
          <div key={item.id} className="sky-vk-drow" data-decided={Boolean(picked) || undefined}>
            {photo && <img className="sky-vk-drow-thumb" src={photo.src} alt={photo.alt ?? item.title} />}
            <div className="sky-vk-drow-copy">
              <div className="sky-vk-drow-head">
                <strong>{item.title}</strong>
                {item.price && <span className="sky-vk-drow-price">{item.price}</span>}
                {item.owner && <span className="sky-vk-drow-owner">{item.owner}</span>}
              </div>
              {item.subtitle && <p className="sky-vk-drow-sub">{item.subtitle}</p>}
              {item.flag && (
                <Badge variant="light" color="orange" size="xs" mt={4}>
                  {item.flag}
                </Badge>
              )}
              {item.meta && <span className="sky-vk-drow-meta">{item.meta}</span>}
            </div>
            <div className="sky-vk-drow-actions">
              {options.map((opt) => {
                const active = picked === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className="sky-vk-chip"
                    data-active={active || undefined}
                    data-tone={opt.tone ?? 'default'}
                    aria-pressed={active}
                    onClick={() => handleSelect(item.id, active ? undefined : opt.value)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
