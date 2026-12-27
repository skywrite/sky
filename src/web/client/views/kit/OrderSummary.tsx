import { Badge } from '@mantine/core'
import type { ViewInspectorDetail } from '#lib/views/schema.ts'
import { useSkyView } from './context.ts'
import { Inspectable } from './Inspectable.tsx'

export interface OrderLineItem {
  label: string
  value: string
  inspect?: ViewInspectorDetail
}

export interface OrderSummaryProps {
  title: string
  retailer: string
  variant?: string
  photoId?: string
  lines: readonly OrderLineItem[]
  total: string
  totalInspect?: ViewInspectorDetail
  stockStatus?: string
  stockColor?: string
  flags?: readonly string[]
  note?: string
}

export function OrderSummary({
  title,
  retailer,
  variant,
  photoId,
  lines,
  total,
  totalInspect,
  stockStatus,
  stockColor = 'teal',
  flags,
  note,
}: OrderSummaryProps) {
  const { photos } = useSkyView()
  const photo = photoId ? photos[photoId] : undefined

  return (
    <section className="sky-vk-order" aria-label="Order summary">
      <div className="sky-vk-order-head">
        {photo && <img className="sky-vk-order-photo" src={photo.src} alt={photo.alt ?? title} />}
        <div className="sky-vk-order-meta">
          <div className="sky-vk-order-title-row">
            <strong>{title}</strong>
            {stockStatus && (
              <Badge variant="light" color={stockColor} size="xs">
                {stockStatus}
              </Badge>
            )}
          </div>
          <span className="sky-vk-order-sub">{[retailer, variant].filter(Boolean).join(' · ')}</span>
        </div>
      </div>

      <dl className="sky-vk-order-lines">
        {lines.map((line) => (
          <div key={line.label} className="sky-vk-order-line">
            <dt>{line.label}</dt>
            <dd>{line.inspect ? <Inspectable detail={line.inspect}>{line.value}</Inspectable> : line.value}</dd>
          </div>
        ))}
        <div className="sky-vk-order-line sky-vk-order-total">
          <dt>Final order total</dt>
          <dd>{totalInspect ? <Inspectable detail={totalInspect}>{total}</Inspectable> : total}</dd>
        </div>
      </dl>

      {flags && flags.length > 0 && (
        <div className="sky-vk-order-flags" role="note">
          <strong>Check before confirming</strong>
          <ul>
            {flags.map((flag) => (
              <li key={flag}>{flag}</li>
            ))}
          </ul>
        </div>
      )}

      {note && <p className="sky-vk-order-note">{note}</p>}
    </section>
  )
}
