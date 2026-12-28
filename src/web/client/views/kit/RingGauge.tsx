import { RingProgress } from '@mantine/core'

export interface RingGaugeItem {
  label: string
  value: number
  target: number
  displayValue?: string
  subtitle?: string
  color?: string
}

export interface RingGaugeProps {
  items: readonly RingGaugeItem[]
  size?: number
}

const RING_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)']

export function RingGauge({ items, size = 96 }: RingGaugeProps) {
  if (!items.length) return null
  return (
    <div className="sky-vk-rings">
      {items.map((item, idx) => {
        const pct = item.target > 0 ? Math.max(0, Math.min(100, Math.round((item.value / item.target) * 100))) : 0
        const color = item.color ?? RING_COLORS[idx % RING_COLORS.length]!
        return (
          <div key={item.label} className="sky-vk-ring-card">
            <RingProgress
              size={size}
              thickness={8}
              roundCaps
              sections={[{ value: pct, color }]}
              label={<span className="sky-vk-ring-pct">{pct}%</span>}
            />
            <div className="sky-vk-ring-meta">
              <span className="sky-vk-ring-label">{item.label}</span>
              <strong className="sky-vk-ring-val">{item.displayValue ?? `${item.value} / ${item.target}`}</strong>
              {item.subtitle && <span className="sky-vk-ring-sub">{item.subtitle}</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
