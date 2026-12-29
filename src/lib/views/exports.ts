/**
 * Single source of truth for named exports exposed to sandboxed agent views via `import { ... } from '@sky/view'`
 * and `import { ... } from 'react'`.
 *
 * Shared by the memory-only view compiler (`src/lib/views/compile.ts`) and the iframe runtime
 * (`src/web/client/views/runtime.tsx`) so compile-time validation and runtime bindings cannot drift.
 */

export const REACT_NAMED_EXPORTS = [
  'Children',
  'Component',
  'Fragment',
  'StrictMode',
  'Suspense',
  'createContext',
  'createElement',
  'forwardRef',
  'isValidElement',
  'memo',
  'useCallback',
  'useContext',
  'useEffect',
  'useId',
  'useLayoutEffect',
  'useMemo',
  'useReducer',
  'useRef',
  'useState',
] as const

export const SKY_VIEW_EXPORTS = [
  'useSkyView',
  // Domain-neutral decision & visual primitives
  'PhotoFocus',
  'OptionCards',
  'ReviewDeck',
  'DecisionList',
  'OrderSummary',
  'MetricStrip',
  'Inspectable',
  // Charts (@bklit/ui + Mantine rings)
  'TimeSeriesChart',
  'BarChart',
  'RingGauge',
  'SankeyChart',
  // Interactive Slide Decks
  'SlideDeck',
  'Slide',
  'SlideMedia',
  'SlideMetrics',
  'useDeckState',
  // Layout & interactive controls (Mantine)
  'Alert',
  'Badge',
  'Card',
  'Divider',
  'Group',
  'NumberInput',
  'SegmentedControl',
  'SimpleGrid',
  'Slider',
  'Stack',
  'Switch',
  'Text',
  'TextInput',
  'Title',
  // Formatting helpers
  'formatNumber',
  'formatUsd',
  'formatUsdExact',
] as const

export type SkyViewExportName = (typeof SKY_VIEW_EXPORTS)[number]
