import '@mantine/core/styles.css'
import '@bklit/ui/styles.css'
import '../shell/tokens.css'
import './kit/kit.css'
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
import { SkyViewContext, type SkyViewPhoto, useSkyView } from './kit/context.ts'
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
import { TimeSeriesChart } from './kit/TimeSeriesChart.tsx'

type GuestComponent = ComponentType<{ data: Record<string, unknown>; photos: Record<string, SkyViewPhoto> }>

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
}

globalThis.__SKY_VIEW_MODULES__ = {
  react: React,
  jsxRuntime,
  skyView: skyViewKit,
}

function post(message: Record<string, unknown>) {
  window.parent.postMessage(message, '*')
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

function SkyViewHost({ ViewComponent }: { ViewComponent: GuestComponent }) {
  const { setColorScheme } = useMantineColorScheme()
  const [initialized, setInitialized] = useState(false)
  const [data, setData] = useState<Record<string, unknown>>({})
  const [photos, setPhotos] = useState<Record<string, SkyViewPhoto>>({})
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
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
        setInitialized(true)
      } else if (msg.type === 'sky-view:theme' && (msg.colorScheme === 'dark' || msg.colorScheme === 'light')) {
        setColorScheme(msg.colorScheme)
        document.documentElement.setAttribute('data-mantine-color-scheme', msg.colorScheme)
      }
    }
    window.addEventListener('message', onMessage)
    post({ type: 'sky-view:ready' })
    return () => window.removeEventListener('message', onMessage)
  }, [setColorScheme])

  useEffect(() => {
    const node = containerRef.current
    if (!node) return
    const report = () => {
      const rectHeight = node.getBoundingClientRect().height
      const height = Math.ceil(Math.max(rectHeight, node.scrollHeight, document.body.scrollHeight)) + 22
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
  }, [initialized])

  const setAnswer = useCallback((answer: ViewDraftAnswer) => {
    post({ type: 'sky-view:answer', answer })
  }, [])

  const clearAnswer = useCallback(() => {
    post({ type: 'sky-view:clear-answer' })
  }, [])

  const inspect = useCallback((detail: ViewInspectorDetail) => {
    post({ type: 'sky-view:inspect', detail })
  }, [])

  return (
    <div ref={containerRef} id="sky-view-root">
      {initialized && (
        <SkyViewContext.Provider value={{ data, photos, setAnswer, clearAnswer, inspect }}>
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
