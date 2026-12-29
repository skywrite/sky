import { createContext, useCallback, useContext, useState } from 'react'
import type { AppChoice } from '#lib/views/decisions.ts'
import type { DeckEdits } from '#lib/views/deckEdits.ts'
import type { ViewDraftAnswer, ViewInspectorDetail } from '#lib/views/schema.ts'
import type { ResolvedSlideTheme } from '#lib/views/themeTypes.ts'

export type ViewRenderMode = 'interactive' | 'stage' | 'presenter-current' | 'presenter-next' | 'print'
export type DeckTheme = string

export interface DeckSlideMeta {
  sourceIndex: number
  kicker?: string
  title?: string
  notes: string[]
  hidden?: boolean
}

export interface DeckReport {
  title?: string
  index: number
  slideCount: number
  theme: DeckTheme
  slides: DeckSlideMeta[]
  /** True only when triggered by an explicit user slide/theme action inside this frame. */
  userAction?: boolean
}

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
  themes: readonly ResolvedSlideTheme[]
  defaultTheme: string | null
  deckEdits?: DeckEdits | null
  renderMode: ViewRenderMode
  deckSync: {
    index?: number
    theme?: DeckTheme
    sharedState: Record<string, unknown>
  }
  choices: Readonly<Record<string, string>>
  showChoices: (item: AppChoice | null) => void
  setAnswer: (answer: ViewDraftAnswer) => void
  clearAnswer: () => void
  inspect: (detail: ViewInspectorDetail) => void
  reportDeck: (report: DeckReport) => void
  setSharedValue: (key: string, value: unknown) => void
  requestCloseStage: () => void
}

const noop = () => {}

export const SkyViewContext = createContext<SkyViewContextValue>({
  data: {},
  photos: {},
  themes: [],
  defaultTheme: null,
  deckEdits: null,
  renderMode: 'interactive',
  deckSync: { sharedState: {} },
  choices: {},
  showChoices: noop,
  setAnswer: noop,
  clearAnswer: noop,
  inspect: noop,
  reportDeck: noop,
  setSharedValue: noop,
  requestCloseStage: noop,
})

export function useSkyView(): SkyViewContextValue {
  return useContext(SkyViewContext)
}

/**
 * State hook for interactive slide controls (sliders, toggles, scenario selectors) that automatically
 * syncs live between Presenter Console, Audience Stage, and PDF export.
 */
export function useDeckState<T>(key: string, initialValue: T): [T, (next: T | ((prev: T) => T)) => void] {
  const { deckSync, setSharedValue } = useSkyView()
  const [local, setLocal] = useState<T>(() =>
    key in deckSync.sharedState ? (deckSync.sharedState[key] as T) : initialValue,
  )
  const hasRemote = key in deckSync.sharedState
  const current = hasRemote ? (deckSync.sharedState[key] as T) : local

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(current) : next
      setLocal(resolved)
      setSharedValue(key, resolved)
    },
    [current, key, setSharedValue],
  )

  return [current, setValue]
}
