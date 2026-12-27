import { Badge } from '@mantine/core'
import { useSkyView } from './context.ts'

export interface OptionCardItem {
  id: string
  title: string
  subtitle?: string
  price?: string
  badge?: string
  badgeColor?: string
  photoId?: string
  summary?: string
  pros?: readonly string[]
  flags?: readonly string[]
  meta?: string
}

export interface OptionCardsProps {
  options: readonly OptionCardItem[]
  value: string | readonly string[] | null
  onChange: (next: string | string[]) => void
  multiple?: boolean
}

export function OptionCards({ options, value, onChange, multiple = false }: OptionCardsProps) {
  const { photos } = useSkyView()
  const selectedIds = new Set(Array.isArray(value) ? value : value ? [value] : [])

  const toggle = (id: string) => {
    if (!multiple) {
      onChange(id)
      return
    }
    const next = new Set(selectedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange([...next])
  }

  return (
    <div className="sky-vk-options">
      {options.map((opt) => {
        const selected = selectedIds.has(opt.id)
        const photo = opt.photoId ? photos[opt.photoId] : undefined
        return (
          <button
            key={opt.id}
            type="button"
            className="sky-vk-option"
            data-selected={selected || undefined}
            aria-pressed={selected}
            onClick={() => toggle(opt.id)}
          >
            {photo && (
              <div className="sky-vk-option-photo">
                <img src={photo.src} alt={photo.alt ?? opt.title} />
              </div>
            )}
            <div className="sky-vk-option-body">
              <div className="sky-vk-option-head">
                <strong className="sky-vk-option-title">{opt.title}</strong>
                {opt.price && <span className="sky-vk-option-price">{opt.price}</span>}
              </div>
              {(opt.subtitle || opt.badge) && (
                <div className="sky-vk-option-sub">
                  {opt.subtitle && <span>{opt.subtitle}</span>}
                  {opt.badge && (
                    <Badge variant="light" color={opt.badgeColor ?? 'blue'} size="xs">
                      {opt.badge}
                    </Badge>
                  )}
                </div>
              )}
              {opt.summary && <p className="sky-vk-option-summary">{opt.summary}</p>}
              {opt.pros && opt.pros.length > 0 && (
                <ul className="sky-vk-option-list" data-kind="pro">
                  {opt.pros.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {opt.flags && opt.flags.length > 0 && (
                <ul className="sky-vk-option-list" data-kind="flag">
                  {opt.flags.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {opt.meta && <span className="sky-vk-option-meta">{opt.meta}</span>}
            </div>
          </button>
        )
      })}
    </div>
  )
}
