import { Badge, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { FocusRegion } from './context.ts'
import { PhotoFocus } from './PhotoFocus.tsx'

export interface ReviewDeckOption {
  value: string
  label: string
  tone?: 'default' | 'positive' | 'negative' | 'warning'
}

export interface ReviewDeckItem {
  id: string
  title: string
  retailer?: string
  price?: string
  stock?: string
  stockColor?: string
  match?: string
  concerns?: string
  recommendation?: string
  photoId?: string
  photoCaption?: string
  highlight?: FocusRegion
  allowFocus?: boolean
}

export interface ReviewDeckProps {
  items: readonly ReviewDeckItem[]
  choices: Record<string, string | undefined>
  onChange: (id: string, choice: string | undefined) => void
  notes?: Record<string, string>
  onNoteChange?: (id: string, note: string) => void
  onFocusChange?: (id: string, region: FocusRegion) => void
  options?: readonly ReviewDeckOption[]
  autoAdvance?: boolean
}

const DEFAULT_OPTIONS: readonly ReviewDeckOption[] = [
  { value: 'buy', label: 'Buy', tone: 'positive' },
  { value: 'research', label: 'Research' },
  { value: 'pass', label: 'Pass', tone: 'negative' },
  { value: 'out-of-stock', label: 'Out of stock', tone: 'warning' },
  { value: 'not-a-product', label: 'Not a product' },
]

export function ReviewDeck({
  items,
  choices,
  onChange,
  notes,
  onNoteChange,
  onFocusChange,
  options = DEFAULT_OPTIONS,
  autoAdvance = true,
}: ReviewDeckProps) {
  const [index, setIndex] = useState(0)
  const safeIndex = items.length ? Math.min(index, items.length - 1) : 0
  const item = items[safeIndex]

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (event.key === 'ArrowLeft') setIndex((prev) => Math.max(0, prev - 1))
      if (event.key === 'ArrowRight') setIndex((prev) => Math.min(items.length - 1, prev + 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [items.length])

  if (!item) return null

  const decidedCount = items.filter((entry) => Boolean(choices[entry.id])).length
  const picked = choices[item.id]

  const pick = (value: string) => {
    const nextValue = picked === value ? undefined : value
    onChange(item.id, nextValue)
    if (autoAdvance && nextValue && items.length > 1) {
      const nextUndecided = items.findIndex((entry, i) => i > safeIndex && !choices[entry.id])
      if (nextUndecided >= 0) setIndex(nextUndecided)
      else {
        const earlier = items.findIndex((entry, i) => i !== safeIndex && !choices[entry.id])
        if (earlier >= 0) setIndex(earlier)
      }
    }
  }

  return (
    <section className="sky-vk-deck" aria-label="Item review">
      <div className="sky-vk-deck-top">
        <span className="sky-vk-deck-pos">
          Item {safeIndex + 1} of {items.length} · <strong>{decidedCount} decided</strong>
        </span>
        {items.length > 1 && (
          <div className="sky-vk-deck-nav">
            <button
              type="button"
              className="sky-vk-chip"
              disabled={safeIndex === 0}
              onClick={() => setIndex(safeIndex - 1)}
            >
              ← Prev
            </button>
            <button
              type="button"
              className="sky-vk-chip"
              disabled={safeIndex + 1 >= items.length}
              onClick={() => setIndex(safeIndex + 1)}
            >
              Next →
            </button>
          </div>
        )}
      </div>

      <div className="sky-vk-deck-grid" data-no-photo={!item.photoId || undefined}>
        {item.photoId && (
          <PhotoFocus
            photoId={item.photoId}
            alt={item.title}
            caption={item.photoCaption}
            highlight={item.highlight}
            selectable={Boolean(item.allowFocus && onFocusChange)}
            onFocusChange={onFocusChange ? (region) => onFocusChange(item.id, region) : undefined}
          />
        )}

        <div className="sky-vk-deck-info">
          <div className="sky-vk-deck-head">
            <h3>{item.title}</h3>
            {item.price && <span className="sky-vk-deck-price">{item.price}</span>}
          </div>

          {(item.retailer || item.stock) && (
            <div className="sky-vk-deck-sub">
              {item.retailer && <span>{item.retailer}</span>}
              {item.stock && (
                <Badge variant="light" color={item.stockColor ?? 'teal'} size="xs">
                  {item.stock}
                </Badge>
              )}
            </div>
          )}

          {item.match && (
            <p className="sky-vk-deck-fact">
              <strong>Match</strong> {item.match}
            </p>
          )}
          {item.concerns && (
            <p className="sky-vk-deck-concern">
              <strong>Red flag</strong> {item.concerns}
            </p>
          )}
          {item.recommendation && (
            <p className="sky-vk-deck-fact">
              <strong>Note</strong> {item.recommendation}
            </p>
          )}

          <div className="sky-vk-deck-choices">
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
                  onClick={() => pick(opt.value)}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>

          {onNoteChange && (
            <TextInput
              size="xs"
              label="Optional note"
              placeholder="e.g. Check if it comes in walnut, or confirm size"
              value={notes?.[item.id] ?? ''}
              onChange={(event) => onNoteChange(item.id, event.currentTarget.value)}
            />
          )}
        </div>
      </div>
    </section>
  )
}
