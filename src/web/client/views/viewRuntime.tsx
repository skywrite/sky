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
import type { SkyViewExportName } from '#lib/views/exports.ts'
import type { ViewDraftAnswer, ViewInspectorDetail } from '#lib/views/schema.ts'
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
import { Slide, SlideDeck, SlideMetrics } from './kit/SlideDeck.tsx'
import { TimeSeriesChart } from './kit/TimeSeriesChart.tsx'

type GuestComponent = ComponentType<{ data: Record<string, unknown>; photos: Record<string, SkyViewPhoto> }>

interface PrintInitPayload {
  colorScheme?: 'light' | 'dark'
  data?: Record<string, unknown>
  photos?: Record<string, SkyViewPhoto>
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
  return val === 'keynote' || val === 'editorial' || val === 'sky'
}

function SkyViewHost({ ViewComponent }: { ViewComponent: GuestComponent }) {
  const { setColorScheme } = useMantineColorScheme()
  const printInit = globalThis.__SKY_VIEW_PRINT_INIT__
  const [initialized, setInitialized] = useState(Boolean(printInit))
  const [data, setData] = useState<Record<string, unknown>>(printInit?.data ?? {})
  const [photos, setPhotos] = useState<Record<string, SkyViewPhoto>>(printInit?.photos ?? {})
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
        if (isRenderMode(msg.renderMode)) setRenderMode(msg.renderMode)
        setDeckSync({
          index: typeof msg.deckIndex === 'number' ? msg.deckIndex : undefined,
          theme: isDeckTheme(msg.deckTheme) ? msg.deckTheme : undefined,
          sharedState:
            msg.sharedState && typeof msg.sharedState === 'object' && !Array.isArray(msg.sharedState)
              ? (msg.sharedState as Record<string, unknown>)
              : {},
        })
        setInitialized(true)
      } else if (msg.type === 'sky-view:theme' && (msg.colorScheme === 'dark' || msg.colorScheme === 'light')) {
        setColorScheme(msg.colorScheme)
        document.documentElement.setAttribute('data-mantine-color-scheme', msg.colorScheme)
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
    if (renderMode === 'stage' || renderMode === 'print') return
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

  const downloadSvg = useCallback((filename: string, svg: string) => {
    post({ type: 'sky-view:download-svg', filename, svg })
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
            renderMode,
            deckSync,
            setAnswer,
            clearAnswer,
            inspect,
            reportDeck,
            setSharedValue,
            downloadSvg,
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
