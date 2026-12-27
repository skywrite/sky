import type { ReactNode } from 'react'
import type { ViewInspectorDetail } from '#lib/views/schema.ts'
import { useSkyView } from './context.ts'

export interface InspectableProps {
  children: ReactNode
  detail: ViewInspectorDetail
  className?: string
}

export function Inspectable({ children, detail, className = '' }: InspectableProps) {
  const { inspect } = useSkyView()
  return (
    <button
      type="button"
      className={`sky-vk-inspectable ${className}`.trim()}
      onClick={() => inspect(detail)}
      title="Click to inspect calculation and source"
    >
      {children}
    </button>
  )
}
