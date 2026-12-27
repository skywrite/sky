import {
  Area,
  ChartBrush,
  ChartBrushLayout,
  ChartCallout,
  ChartTooltip,
  ComposedChart,
  Grid,
  Line,
  Scatter,
  SeriesBar,
  XAxis,
  YAxis,
} from '@bklit/ui'
import { curveMonotoneX } from 'd3-shape'
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chartDateToPlainDate, plainDateToChartDate } from './chartDate.ts'
import { findVisibleExtrema } from './extrema.ts'
import './TimeSeriesChart.css'

export interface TimeSeriesRow {
  date: string
  value: number | null
  trend?: number | null
  formattedValue: string
  dateLabel: string
  axisLabel: string
  detail?: string
}

export interface TimeSeriesChartProps {
  rows: readonly TimeSeriesRow[]
  variant: 'area' | 'bars'
  yDomain: [number, number]
  formatYAxis: (value: number) => string
  seriesLabel: string
  trendLabel?: string
  showTrend?: boolean
  showExtrema?: boolean
  enableBrush?: boolean
  height?: number
  marginLeft?: number
  ariaLabel: string
  /** Optional controls placed in the quiet toolbar row beside Reset zoom. */
  controls?: ReactNode
  /** Notifies the host when brush zoom narrows or clears the visible date range. */
  onVisibleRangeChange?: (range: { start: string; end: string } | null) => void
}

interface ChartDatum extends Record<string, unknown> {
  date: Date
  ymd: string
  value: number | null
  connectedValue: number | null
  dotValue: number | null
  zeroValue: number | null
  trend: number | null
  formattedValue: string
  dateLabel: string
  axisLabel: string
  detail: string
}

/**
 * Sky's shared time-series chart adapter over @bklit/ui ComposedChart.
 *
 * Centralizes Bklit conventions so features don't repeat them:
 * - Instant first paint (no blank reveal clip frame on navigation or polling)
 * - Floating Y domains via memoized `yDomains={{ left: [...] }}`
 * - Honest gap preservation (`connectNulls={false}`) with `Scatter` markers so
 *   isolated single-day observations never disappear or draw needle artifacts
 * - Optional dashed rolling-average overlay and desktop drag-to-zoom brush
 * - Glass date pill tooltip + keyboard readout for recorded days
 */
export function TimeSeriesChart({
  rows,
  variant,
  yDomain,
  formatYAxis,
  seriesLabel,
  trendLabel = '7-day average',
  showTrend = false,
  showExtrema = false,
  enableBrush = false,
  height = 280,
  marginLeft = 64,
  ariaLabel,
  controls,
  onVisibleRangeChange,
}: TimeSeriesChartProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [stageWidth, setStageWidth] = useState(800)
  const [kbdIndex, setKbdIndex] = useState<number | null>(null)

  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const next = Math.round(el.clientWidth)
      if (next > 0) setStageWidth(next)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const recordedIndices = useMemo(() => rows.flatMap((row, index) => (row.value === null ? [] : [index])), [rows])

  const showAllDots = variant === 'area' && recordedIndices.length <= 45
  const hasExplicitZeroBars = useMemo(() => variant === 'bars' && rows.some((row) => row.value === 0), [variant, rows])
  const yDomains = useMemo(() => ({ left: yDomain }), [yDomain[0], yDomain[1]])

  const chartData = useMemo<ChartDatum[]>(() => {
    return rows.map((row, index) => {
      const prev = rows[index - 1]?.value
      const next = rows[index + 1]?.value
      const hasNeighbor = (prev !== null && prev !== undefined) || (next !== null && next !== undefined)
      const isIsolated = row.value !== null && !hasNeighbor
      return {
        date: plainDateToChartDate(row.date),
        ymd: row.date,
        value: row.value,
        // Keep isolated 1-day points out of Area so d3.area never emits a vertical hairline needle.
        connectedValue: variant === 'area' && row.value !== null && hasNeighbor ? row.value : null,
        dotValue: variant === 'area' && row.value !== null && (showAllDots || isIsolated) ? row.value : null,
        zeroValue: variant === 'bars' && row.value === 0 ? 0 : null,
        trend: showTrend && row.trend !== undefined ? row.trend : null,
        formattedValue: row.formattedValue,
        dateLabel: row.dateLabel,
        axisLabel: row.axisLabel,
        detail: row.detail ?? '',
      }
    })
  }, [rows, variant, showAllDots, showTrend])

  const dateLabels = useMemo(() => chartData.map((d) => d.dateLabel), [chartData])
  const axisLabels = useMemo(() => chartData.map((d) => d.axisLabel), [chartData])
  const hasConnectedArea = useMemo(
    () => variant === 'area' && chartData.some((d) => d.connectedValue !== null),
    [variant, chartData],
  )
  const hasTrendData = useMemo(() => showTrend && chartData.some((d) => d.trend !== null), [showTrend, chartData])
  const brushEnabled = enableBrush && stageWidth >= 520 && chartData.length >= 21 && recordedIndices.length >= 4

  const hasLongAxisLabels = useMemo(() => axisLabels.some((label) => label.length > 7), [axisLabels])
  const marginRight = hasLongAxisLabels ? 36 : 20
  const marginTop = showExtrema ? 30 : 18
  const xTicks = useMemo(() => {
    const plotWidth = Math.max(120, stageWidth - marginLeft - marginRight)
    const minSlot = hasLongAxisLabels ? 115 : 78
    return Math.max(2, Math.min(6, Math.floor(plotWidth / minSlot) + 1))
  }, [stageWidth, marginLeft, marginRight, hasLongAxisLabels])

  const margin = useMemo(
    () => ({ top: marginTop, right: marginRight, bottom: 38, left: marginLeft }),
    [marginTop, marginLeft, marginRight],
  )
  const instantTransition = useMemo(() => ({ duration: 0 }), [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!recordedIndices.length) return
    if (event.key === 'Escape') {
      setKbdIndex(null)
      return
    }
    const pos = kbdIndex === null ? -1 : recordedIndices.indexOf(kbdIndex)
    const nextPos = {
      ArrowLeft: pos < 0 ? recordedIndices.length - 1 : pos - 1,
      ArrowRight: pos < 0 ? 0 : pos + 1,
      Home: 0,
      End: recordedIndices.length - 1,
    }[event.key]
    if (nextPos === undefined) return
    event.preventDefault()
    setKbdIndex(recordedIndices[Math.max(0, Math.min(recordedIndices.length - 1, nextPos))]!)
  }

  const activeKbdRow = kbdIndex !== null ? rows[kbdIndex] : null

  return (
    <div ref={hostRef} className="sky-chart-ts">
      <ChartBrushLayout
        data={chartData}
        xDataKey="date"
        enabled={brushEnabled}
        height={48}
        fitMainContent
        brushStrip={({ brushSelection, onBrushSelectionChange }) => (
          <ComposedChart
            data={chartData}
            xDataKey="date"
            aspectRatio=""
            className="sky-chart-ts-canvas"
            style={{ height: 48 }}
            margin={{ top: 4, right: marginRight, bottom: 4, left: marginLeft }}
            yDomains={yDomains}
            animationDuration={0}
          >
            {variant === 'bars' ? (
              <SeriesBar dataKey="value" fill="var(--chart-1)" radius={2} animate={false} />
            ) : hasConnectedArea ? (
              <Area
                dataKey="connectedValue"
                fill="var(--chart-1)"
                fillOpacity={0.14}
                stroke="var(--chart-1)"
                strokeWidth={1.5}
                curve={curveMonotoneX}
                connectNulls={false}
                animate={false}
              />
            ) : (
              <Scatter dataKey="dotValue" fill="var(--chart-1)" radius={2.5} fadeOnHover={false} animate={false} />
            )}
            <ChartBrush
              selection={brushSelection}
              onSelectionChange={(next) => {
                onBrushSelectionChange(next)
                if (!onVisibleRangeChange) return
                const narrowed =
                  next !== null &&
                  chartData.length > 1 &&
                  (next.start.getTime() > chartData[0]!.date.getTime() + 1000 ||
                    next.end.getTime() < chartData.at(-1)!.date.getTime() - 1000)
                onVisibleRangeChange(
                  narrowed
                    ? { start: chartDateToPlainDate(next.start).ymd, end: chartDateToPlainDate(next.end).ymd }
                    : null,
                )
              }}
            />
          </ComposedChart>
        )}
      >
        {({ xDomain, xDomainSlotCount, brushSelection, onBrushSelectionChange }) => {
          const isZoomed =
            brushEnabled &&
            brushSelection !== null &&
            chartData.length > 1 &&
            (brushSelection.start.getTime() > chartData[0]!.date.getTime() + 1000 ||
              brushSelection.end.getTime() < chartData.at(-1)!.date.getTime() - 1000)

          const visibleExtrema = showExtrema && variant === 'area' ? findVisibleExtrema(chartData, xDomain) : null
          const ySpan = yDomain[1] - yDomain[0] || 1
          const minNearBottom = visibleExtrema ? (visibleExtrema.min.value - yDomain[0]) / ySpan < 0.22 : false
          const calloutLength = stageWidth < 460 ? 14 : 18
          const calloutFontSize = stageWidth < 460 ? 10.5 : 11.5

          return (
            <>
              {(controls || isZoomed) && (
                <div className="sky-chart-ts-toolbar">
                  {isZoomed && (
                    <button
                      type="button"
                      className="sky-chart-ts-reset"
                      onClick={() => {
                        onBrushSelectionChange(null)
                        onVisibleRangeChange?.(null)
                      }}
                    >
                      Reset zoom
                    </button>
                  )}
                  {controls}
                </div>
              )}
              <div
                className="sky-chart-ts-stage"
                role="img"
                aria-label={ariaLabel}
                tabIndex={0}
                onKeyDown={onKeyDown}
                onBlur={() => setKbdIndex(null)}
              >
                <ComposedChart
                  data={chartData}
                  xDataKey="date"
                  xDomain={xDomain}
                  xDomainSlotCount={xDomainSlotCount}
                  aspectRatio=""
                  className="sky-chart-ts-canvas"
                  style={{ height }}
                  margin={margin}
                  yDomains={yDomains}
                  animationDuration={0}
                  enterTransition={instantTransition}
                >
                  <Grid horizontal fadeHorizontal numTicksRows={4} />
                  {variant === 'bars' ? (
                    <>
                      <SeriesBar dataKey="value" fill="var(--chart-1)" radius={4} animate={false} />
                      {hasExplicitZeroBars && (
                        <Scatter
                          dataKey="zeroValue"
                          fill="var(--chart-1)"
                          outlineWidth={1.5}
                          outlineColor="var(--sky-bg)"
                          radius={3}
                          fadeOnHover={false}
                          animate={false}
                        />
                      )}
                    </>
                  ) : (
                    <>
                      {hasConnectedArea && (
                        <Area
                          dataKey="connectedValue"
                          fill="var(--chart-1)"
                          fillOpacity={0.16}
                          stroke="var(--chart-1)"
                          strokeWidth={2.2}
                          curve={curveMonotoneX}
                          fadeEdges={false}
                          connectNulls={false}
                          animate={false}
                        />
                      )}
                      {hasTrendData && (
                        <Line
                          dataKey="trend"
                          stroke="var(--chart-2)"
                          strokeWidth={2}
                          strokeDasharray="5 4"
                          curve={curveMonotoneX}
                          fadeEdges={false}
                          connectNulls={false}
                          showHighlight={false}
                          animate={false}
                        />
                      )}
                      <Scatter
                        dataKey="dotValue"
                        fill="var(--chart-1)"
                        outlineWidth={1.75}
                        outlineColor="var(--sky-bg)"
                        radius={3.5}
                        fadeOnHover={false}
                        animate={false}
                      />
                      {visibleExtrema && (
                        <>
                          <ChartCallout
                            x={visibleExtrema.max.date}
                            y={visibleExtrema.max.value}
                            label={`Max · ${visibleExtrema.max.formattedValue}`}
                            direction="up-left"
                            color="var(--chart-4)"
                            marker="circle"
                            markerSize={7}
                            filled
                            length={calloutLength}
                            fontSize={calloutFontSize}
                            fontFamily="inherit"
                          />
                          <ChartCallout
                            x={visibleExtrema.min.date}
                            y={visibleExtrema.min.value}
                            label={`Min · ${visibleExtrema.min.formattedValue}`}
                            direction={minNearBottom ? 'up-right' : 'down-right'}
                            color="var(--chart-2)"
                            marker="circle"
                            markerSize={7}
                            filled
                            length={calloutLength}
                            fontSize={calloutFontSize}
                            fontFamily="inherit"
                          />
                        </>
                      )}
                    </>
                  )}
                  <YAxis numTicks={5} formatValue={formatYAxis} />
                  <XAxis numTicks={xTicks} labels={axisLabels} />
                  <ChartTooltip
                    datePillVariant="glass"
                    dateLabels={dateLabels}
                    rows={(pt) => {
                      const val = pt.value
                      const detail = typeof pt.detail === 'string' && pt.detail ? ` (${pt.detail})` : ''
                      if (typeof val !== 'number') {
                        return [
                          {
                            color: 'var(--chart-foreground-muted)',
                            label: seriesLabel,
                            value: 'No entry',
                          },
                        ]
                      }
                      const out = [
                        {
                          color: 'var(--chart-1)',
                          label: seriesLabel,
                          value: `${String(pt.formattedValue)}${detail}`,
                        },
                      ]
                      if (hasTrendData && typeof pt.trend === 'number') {
                        out.push({
                          color: 'var(--chart-2)',
                          label: trendLabel,
                          value: formatYAxis(pt.trend),
                        })
                      }
                      return out
                    }}
                  />
                </ComposedChart>
              </div>
            </>
          )
        }}
      </ChartBrushLayout>

      {activeKbdRow && (
        <div className="sky-chart-ts-kbd-tip" role="status" aria-live="polite">
          <span>
            {activeKbdRow.dateLabel}
            {activeKbdRow.detail ? ` · ${activeKbdRow.detail}` : ''}
          </span>
          <strong>{activeKbdRow.formattedValue}</strong>
        </div>
      )}
    </div>
  )
}
