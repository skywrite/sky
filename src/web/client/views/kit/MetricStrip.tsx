import type { ViewInspectorDetail } from '#lib/views/schema.ts'
import { Inspectable } from './Inspectable.tsx'

export interface MetricItem {
  label: string
  value: string
  tone?: 'default' | 'positive' | 'negative' | 'warning'
  hint?: string
  inspect?: ViewInspectorDetail
}

export interface MetricStripProps {
  items: readonly MetricItem[]
}

export function MetricStrip({ items }: MetricStripProps) {
  return (
    <div className="sky-vk-metrics">
      {items.map((item) => (
        <div key={item.label} className="sky-vk-metric">
          <span className="sky-vk-metric-label">{item.label}</span>
          <strong className="sky-vk-metric-val" data-tone={item.tone ?? 'default'}>
            {item.inspect ? <Inspectable detail={item.inspect}>{item.value}</Inspectable> : item.value}
          </strong>
          {item.hint && <span className="sky-vk-metric-hint">{item.hint}</span>}
        </div>
      ))}
    </div>
  )
}
