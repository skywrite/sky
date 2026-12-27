import { createContext, useContext } from 'react'
import type { ViewDraftAnswer, ViewInspectorDetail } from '#lib/views/schema.ts'

export interface SkyViewPhoto {
  src: string
  alt?: string
}

export interface FocusRegion {
  x: number
  y: number
  w: number
  h: number
  label?: string
}

export interface SkyViewContextValue {
  data: Record<string, unknown>
  photos: Record<string, SkyViewPhoto>
  setAnswer: (answer: ViewDraftAnswer) => void
  clearAnswer: () => void
  inspect: (detail: ViewInspectorDetail) => void
}

const noop = () => {}

export const SkyViewContext = createContext<SkyViewContextValue>({
  data: {},
  photos: {},
  setAnswer: noop,
  clearAnswer: noop,
  inspect: noop,
})

export function useSkyView(): SkyViewContextValue {
  return useContext(SkyViewContext)
}
