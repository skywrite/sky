import '@mantine/core/styles.css'
import '@bklit/ui/styles.css'
import '../shell/tokens.css'
import './kit/kit.css'
import './kit/SlideDeck.css'
import {
  Alert,
  Badge,
  Card,
  Divider,
  Group,
  MantineProvider,
  NumberInput,
  SegmentedControl,
  SimpleGrid,
  Slider,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
  useMantineColorScheme,
} from '@mantine/core'
import React, { Component, type ComponentType, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'
import type { AppChoice } from '#lib/views/decisions.ts'
import type { DeckEdits } from '#lib/views/deckEdits.ts'
import type { SkyViewExportName } from '#lib/views/exports.ts'
import type { ViewDraftAnswer, ViewInspectorDetail } from '#lib/views/schema.ts'
import type { ResolvedSlideTheme } from '#lib/views/themeTypes.ts'
import { skyTheme } from '../shell/theme.ts'
import { BarChart } from './kit/BarChart.tsx'
import {
  type DeckReport,
  type DeckTheme,
  SkyViewContext,
  type SkyViewPhoto,
  useDeckState,
  useSkyView,
  type ViewRenderMode,
} from './kit/context.ts'
import { DecisionList } from './kit/DecisionList.tsx'
import { formatNumber, formatUsd, formatUsdExact } from './kit/format.ts'
import { Inspectable } from './kit/Inspectable.tsx'
import { MetricStrip } from './kit/MetricStrip.tsx'
import { OptionCards } from './kit/OptionCards.tsx'
import { OrderSummary } from './kit/OrderSummary.tsx'
import { PhotoFocus } from './kit/PhotoFocus.tsx'
import { ReviewDeck } from './kit/ReviewDeck.tsx'
import { RingGauge } from './kit/RingGauge.tsx'
import { SankeyChart } from './kit/SankeyChart.tsx'
import { Slide, SlideDeck, SlideMedia, SlideMetrics } from './kit/SlideDeck.tsx'
import { TimeSeriesChart } from './kit/TimeSeriesChart.tsx'

type GuestComponent = ComponentType<{ data: Record<string, unknown>; photos: Record<string, SkyViewPhoto> }>

interface PrintInitPayload {
  colorScheme?: 'light' | 'dark'
  data?: Record<string, unknown>
  photos?: Record<string, SkyViewPhoto>
  themes?: ResolvedSlideTheme[]
  defaultTheme?: string | null
  deckEdits?: DeckEdits | null
  renderMode?: ViewRenderMode
  deckTheme?: DeckTheme
  sharedState?: Record<string, unknown>
}

const skyViewKit: Record<SkyViewExportName, unknown> = {
  useSkyView,
  PhotoFocus,
  OptionCards,
  ReviewDeck,
  DecisionList,
  OrderSummary,
  MetricStrip,
  Inspectable,
  TimeSeriesChart,
  BarChart,
  RingGauge,
  SankeyChart,
  SlideDeck,
  Slide,
  SlideMedia,
  SlideMetrics,
  useDeckState,
  Alert,
  Badge,
  Card,
  Divider,
  Group,
  NumberInput,
  SegmentedControl,
  SimpleGrid,
  Slider,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
  formatNumber,
  formatUsd,
  formatUsdExact,
}

declare global {
  var __SKY_VIEW_MODULES__:
    | {
        react: typeof React
        jsxRuntime: typeof jsxRuntime
        skyView: Record<SkyViewExportName, unknown>
      }
    | undefined
  var __SKY_MOUNT_VIEW__: ((ViewComponent: GuestComponent) => void) | undefined
  var __SKY_VIEW_PRINT_INIT__: PrintInitPayload | undefined
}

globalThis.__SKY_VIEW_MODULES__ = {
  react: React,
  jsxRuntime,
  skyView: skyViewKit,
}

function post(message: Record<string, unknown>) {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage(message, '*')
  }
}

class ViewErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  override state = { message: null as string | null }

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) }
  }

  override componentDidCatch(error: unknown) {
    post({ type: 'sky-view:error', message: error instanceof Error ? error.message : String(error) })
  }

  override render() {
    if (this.state.message) {
      return <div className="sky-vk-error">Could not render interactive view: {this.state.message}</div>
    }
    return this.props.children
  }
}

function isRenderMode(val: unknown): val is ViewRenderMode {
  return (
    val === 'interactive' ||
    val === 'stage' ||
    val === 'presenter-current' ||
    val === 'presenter-next' ||
    val === 'print'
  )
}

function isDeckTheme(val: unknown): val is DeckTheme {
  return typeof val === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(val)
}

function buildThemeFontsCss(themes: readonly ResolvedSlideTheme[]): string {
  const rules: string[] = []
  for (const theme of themes) {
    for (const face of theme.fontFaces ?? []) {
      const family = face.family.replace(/['\\]/g, '')
      rules.push(
        `@font-face{font-family:'${family}';src:url(${face.dataUri}) format('${face.format}');font-weight:${face.weight};font-style:${face.style};font-display:swap;}`,
      )
    }
  }
  return rules.join('\n')
}

function SkyViewHost({ ViewComponent }: { ViewComponent: GuestComponent }) {
  const { setColorScheme } = useMantineColorScheme()
  const printInit = globalThis.__SKY_VIEW_PRINT_INIT__
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [initialized, setInitialized] = useState(Boolean(printInit))
  const [data, setData] = useState<Record<string, unknown>>(printInit?.data ?? {})
  const [photos, setPhotos] = useState<Record<string, SkyViewPhoto>>(printInit?.photos ?? {})
  const [themes, setThemes] = useState<ResolvedSlideTheme[]>(printInit?.themes ?? [])
  const [defaultTheme, setDefaultTheme] = useState<string | null>(printInit?.defaultTheme ?? null)
  const [deckEdits, setDeckEdits] = useState<DeckEdits | null>(printInit?.deckEdits ?? null)
  const [renderMode, setRenderMode] = useState<ViewRenderMode>(printInit?.renderMode ?? 'interactive')
  const [deckSync, setDeckSync] = useState<{
    index?: number
    theme?: DeckTheme
    sharedState: Record<string, unknown>
  }>({
    theme: printInit?.deckTheme,
    sharedState: printInit?.sharedState ?? {},
  })
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    document.body.dataset.skyViewMode = renderMode
  }, [renderMode])

  useEffect(() => {
    const css = buildThemeFontsCss(themes)
    const id = 'sky-theme-fonts'
    let el = document.getElementById(id) as HTMLStyleElement | null
    if (!css) {
      el?.remove()
      return
    }
    if (!el) {
      el = document.createElement('style')
      el.id = id
      document.head.appendChild(el)
    }
    el.textContent = css
  }, [themes])

  useEffect(() => {
    if (printInit) {
      if (printInit.colorScheme === 'dark' || printInit.colorScheme === 'light') {
        setColorScheme(printInit.colorScheme)
        document.documentElement.setAttribute('data-mantine-color-scheme', printInit.colorScheme)
      }
      return
    }
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as Record<string, unknown> | null
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'sky-view:init') {
        if (msg.colorScheme === 'dark' || msg.colorScheme === 'light') {
          setColorScheme(msg.colorScheme)
          document.documentElement.setAttribute('data-mantine-color-scheme', msg.colorScheme)
        }
        if (msg.data && typeof msg.data === 'object' && !Array.isArray(msg.data)) {
          setData(msg.data as Record<string, unknown>)
        }
        if (msg.photos && typeof msg.photos === 'object' && !Array.isArray(msg.photos)) {
          setPhotos(msg.photos as Record<string, SkyViewPhoto>)
        }
        if (Array.isArray(msg.themes)) {
          setThemes(msg.themes as ResolvedSlideTheme[])
        }
        if (typeof msg.defaultTheme === 'string' || msg.defaultTheme === null) {
          setDefaultTheme(msg.defaultTheme)
        }
        if ('deckEdits' in msg) {
          setDeckEdits((msg.deckEdits as DeckEdits | null) ?? null)
        }
        if (isRenderMode(msg.renderMode)) setRenderMode(msg.renderMode)
        setDeckSync({
          index: typeof msg.deckIndex === 'number' ? msg.deckIndex : undefined,
          theme: isDeckTheme(msg.deckTheme) ? msg.deckTheme : undefined,
          sharedState:
            msg.sharedState && typeof msg.sharedState === 'object' && !Array.isArray(msg.sharedState)
              ? (msg.sharedState as Record<string, unknown>)
              : {},
        })
        setChoices((msg.choices ?? {}) as Record<string, string>)
        setInitialized(true)
      } else if (msg.type === 'sky-view:choices') {
        setChoices(msg.choices as Record<string, string>)
      } else if (msg.type === 'sky-view:theme' && (msg.colorScheme === 'dark' || msg.colorScheme === 'light')) {
        setColorScheme(msg.colorScheme)
        document.documentElement.setAttribute('data-mantine-color-scheme', msg.colorScheme)
      } else if (msg.type === 'sky-view:themes') {
        if (Array.isArray(msg.themes)) setThemes(msg.themes as ResolvedSlideTheme[])
        if (typeof msg.defaultTheme === 'string' || msg.defaultTheme === null) setDefaultTheme(msg.defaultTheme)
      } else if (msg.type === 'sky-view:deck-edits') {
        setDeckEdits((msg.deckEdits as DeckEdits | null) ?? null)
        if (typeof msg.index === 'number') {
          setDeckSync((prev) => ({ ...prev, index: msg.index as number }))
        }
      } else if (msg.type === 'sky-view:deck-sync') {
        setDeckSync((prev) => ({
          index: typeof msg.index === 'number' ? msg.index : prev.index,
          theme: isDeckTheme(msg.theme) ? msg.theme : prev.theme,
          sharedState:
            msg.sharedState && typeof msg.sharedState === 'object' && !Array.isArray(msg.sharedState)
              ? { ...prev.sharedState, ...(msg.sharedState as Record<string, unknown>) }
              : prev.sharedState,
        }))
        if (isRenderMode(msg.renderMode)) setRenderMode(msg.renderMode)
      }
    }
    window.addEventListener('message', onMessage)
    post({ type: 'sky-view:ready' })
    return () => window.removeEventListener('message', onMessage)
  }, [setColorScheme, printInit])

  useEffect(() => {
    // Keep the previous frame height through a reload. The empty root would move controls below it.
    if (!initialized || renderMode === 'stage' || renderMode === 'print') return
    const node = containerRef.current
    if (!node) return
    const report = () => {
      const rectHeight = node.getBoundingClientRect().height
      const pad = renderMode === 'presenter-current' || renderMode === 'presenter-next' ? 0 : 22
      const height = Math.ceil(Math.max(rectHeight, node.scrollHeight, document.body.scrollHeight)) + pad
      if (height > 0) post({ type: 'sky-view:resize', height })
    }
    report()
    const raf = requestAnimationFrame(report)
    const observer = new ResizeObserver(report)
    observer.observe(node)
    observer.observe(document.body)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [initialized, renderMode])

  const showChoices = useCallback((item: AppChoice | null) => {
    post({ type: 'sky-view:show-choices', item })
  }, [])
  const setAnswer = useCallback((answer: ViewDraftAnswer) => {
    post({ type: 'sky-view:answer', answer })
  }, [])

  const clearAnswer = useCallback(() => {
    post({ type: 'sky-view:clear-answer' })
  }, [])

  const inspect = useCallback((detail: ViewInspectorDetail) => {
    post({ type: 'sky-view:inspect', detail })
  }, [])

  const reportDeck = useCallback((report: DeckReport) => {
    post({ type: 'sky-view:deck', report })
  }, [])

  const setSharedValue = useCallback((key: string, value: unknown) => {
    setDeckSync((prev) => ({ ...prev, sharedState: { ...prev.sharedState, [key]: value } }))
    post({ type: 'sky-view:shared-state', key, value })
  }, [])

  const requestCloseStage = useCallback(() => {
    post({ type: 'sky-view:close-stage' })
  }, [])

  return (
    <div ref={containerRef} id="sky-view-root">
      {initialized && (
        <SkyViewContext.Provider
          value={{
            data,
            photos,
            themes,
            defaultTheme,
            deckEdits,
            renderMode,
            deckSync,
            choices,
            showChoices,
            setAnswer,
            clearAnswer,
            inspect,
            reportDeck,
            setSharedValue,
            requestCloseStage,
          }}
        >
          <ViewErrorBoundary>
            <ViewComponent data={data} photos={photos} />
          </ViewErrorBoundary>
        </SkyViewContext.Provider>
      )}
    </div>
  )
}

globalThis.__SKY_MOUNT_VIEW__ = (ViewComponent: GuestComponent) => {
  const root = document.getElementById('root')
  if (!root) return
  createRoot(root).render(
    <MantineProvider theme={skyTheme} defaultColorScheme="light">
      <SkyViewHost ViewComponent={ViewComponent} />
    </MantineProvider>,
  )
}
