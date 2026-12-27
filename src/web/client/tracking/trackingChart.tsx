import { useMemo, useState } from 'react'
import { formatTrackingValue, type TrackingPoint } from '#lib/tracking/values.ts'
import type { TrackingColumn } from '#shared/models/Tracking/mod.ts'
import { trailingAverage } from '../lib/charts/rollingAverage.ts'
import { SparklineChart } from '../lib/charts/SparklineChart.tsx'
import { TimeSeriesChart, type TimeSeriesRow } from '../lib/charts/TimeSeriesChart.tsx'
import { axisDate, barPath, chartScale, pointDate, tickLabel } from './trackingScale.ts'

/**
 * Deterministic static SVG used only during non-DOM SSR (e.g. renderToStaticMarkup
 * tests) where ResizeObserver cannot measure container boxes for @bklit/ui.
 */
function TrackingChartStatic({
  points,
  column,
  compact,
  label,
}: {
  points: TrackingPoint[]
  column: TrackingColumn
  compact: boolean
  label: string
}) {
  const sum = column.aggregate === 'sum'
  const recorded = points.flatMap((point, index) => (point.value === null ? [] : [index]))
  const scale = chartScale(
    column,
    recorded.map((index) => points[index]!.value!),
    sum,
    !compact,
  )
  const width = compact ? 420 : 880
  const height = compact ? 64 : 260
  const pad = compact ? { top: 6, right: 6, bottom: 6, left: 6 } : { top: 18, right: 18, bottom: 34, left: 56 }
  const plotWidth = Math.max(1, width - pad.left - pad.right)
  const plotHeight = Math.max(1, height - pad.top - pad.bottom)
  const slot = plotWidth / Math.max(1, points.length - 1)
  const x = (index: number) => (points.length === 1 ? pad.left + plotWidth / 2 : pad.left + index * slot)
  const y = (value: number) => pad.top + ((scale.high - value) / (scale.high - scale.low)) * plotHeight
  const baseline = y(Math.min(Math.max(0, scale.low), scale.high))
  const barWidth = Math.max(1.5, Math.min(24, slot * 0.7))
  const radius = Math.min(4, barWidth / 2)

  return (
    <div className={compact ? 'sky-tracking-plot sky-tracking-plot-compact' : 'sky-tracking-plot'}>
      <svg
        className={compact ? 'sky-tracking-spark' : 'sky-tracking-chart'}
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
      >
        {sum
          ? recorded.map((index) => (
              <path
                key={index}
                className="sky-tracking-bar"
                d={barPath(x(index) - barWidth / 2, barWidth, y(points[index]!.value!), baseline, radius)}
              />
            ))
          : recorded.map((index) => (
              <circle
                key={index}
                className="sky-tracking-dot"
                cx={x(index)}
                cy={y(points[index]!.value!)}
                r={compact ? 3 : 4}
              />
            ))}
      </svg>
    </div>
  )
}

/**
 * Tracking metric chart powered by Sky's shared @bklit/ui chart adapters.
 *
 * - Compact cards (`compact`) render a 64px sparkline preserving missing-day gaps.
 * - Detail screens render an interactive floating-domain area/line chart (with an
 *   optional 7-day rolling trend and drag-to-zoom brush on longer ranges) or a
 *   zero-anchored bar chart for cumulative (`sum`) trackers.
 */
export function TrackingChart({
  points,
  column,
  compact = false,
  onVisibleRangeChange,
}: {
  points: TrackingPoint[]
  column: TrackingColumn
  compact?: boolean
  onVisibleRangeChange?: (range: { start: string; end: string } | null) => void
}) {
  const [showTrend, setShowTrend] = useState(true)
  const [showExtrema, setShowExtrema] = useState(true)
  const sum = column.aggregate === 'sum'

  // Keep derived chart arrays stable across 15s background polling when values haven't changed.
  const pointsSignature = useMemo(
    () => points.map((p) => `${p.date}:${p.value ?? ''}:${p.text ?? ''}:${p.count}`).join('|'),
    [points],
  )

  const stablePoints = useMemo(() => points, [pointsSignature])

  const recordedValues = useMemo(
    () => stablePoints.flatMap((point) => (point.value === null ? [] : [point.value])),
    [stablePoints],
  )

  const scale = useMemo(
    () => (recordedValues.length ? chartScale(column, recordedValues, sum, !compact) : null),
    [column, recordedValues, sum, compact],
  )

  const withYear = useMemo(
    () => stablePoints.length > 0 && stablePoints[0]!.date.slice(0, 4) !== stablePoints.at(-1)!.date.slice(0, 4),
    [stablePoints],
  )

  const trendValues = useMemo(
    () => (compact || sum ? [] : trailingAverage(stablePoints, { windowDays: 7, minPoints: 2, maxGapDays: 10 })),
    [stablePoints, compact, sum],
  )

  const hasTrend = useMemo(() => trendValues.some((v) => v !== null), [trendValues])
  const hasExtrema = useMemo(() => {
    if (compact || sum || recordedValues.length < 2) return false
    return Math.min(...recordedValues) !== Math.max(...recordedValues)
  }, [compact, sum, recordedValues])

  const rows = useMemo<TimeSeriesRow[]>(() => {
    if (compact) return []
    return stablePoints.map((point, index) => ({
      date: point.date,
      value: point.value,
      trend: trendValues[index] ?? null,
      formattedValue:
        point.value !== null ? formatTrackingValue(column, point.text ?? String(point.value)) : 'No entry',
      dateLabel: pointDate(point.date),
      axisLabel: axisDate(point.date, withYear),
      detail: point.count > 1 ? `${point.count} entries` : undefined,
    }))
  }, [stablePoints, compact, trendValues, column, withYear])

  const marginLeft = useMemo(() => {
    if (!scale || compact) return 56
    const labels = scale.ticks.map((tick, index) => tickLabel(column, tick, index === scale.ticks.length - 1))
    const longest = labels.reduce((most, text) => Math.max(most, text.length), 0)
    return Math.min(108, Math.max(52, Math.round(longest * 7.6) + 22))
  }, [scale, compact, column])

  if (!scale || !stablePoints.length) {
    return (
      <div className={compact ? 'sky-tracking-spark-empty' : 'sky-tracking-chart-empty'}>
        {stablePoints.some((point) => point.count)
          ? 'Your answers and notes are in the history below.'
          : 'Your first entry starts the picture.'}
      </div>
    )
  }

  const ariaLabel = `${column.name} from ${stablePoints[0]!.date} to ${stablePoints.at(-1)!.date}. Missing entries are gaps.`

  if (typeof window === 'undefined') {
    return <TrackingChartStatic points={stablePoints} column={column} compact={compact} label={ariaLabel} />
  }

  if (compact) {
    return (
      <div className="sky-tracking-plot sky-tracking-plot-compact">
        <SparklineChart
          data={stablePoints}
          variant={sum ? 'bars' : 'area'}
          yDomain={[scale.low, scale.high]}
          height={64}
          ariaLabel={ariaLabel}
        />
      </div>
    )
  }

  const seriesLabel =
    column.aggregate === 'sum'
      ? 'Daily total'
      : column.aggregate === 'mean'
        ? 'Daily average'
        : column.aggregate === 'collect'
          ? 'Recorded'
          : 'Daily entry'

  const formatYAxis = (value: number) => tickLabel(column, value, Math.abs(value - scale.high) < 1e-6)

  const chartControls =
    !sum && (hasTrend || hasExtrema) ? (
      <>
        {hasExtrema && (
          <button
            type="button"
            className={`sky-tracking-trend-toggle${showExtrema ? ' is-active' : ''}`}
            aria-pressed={showExtrema}
            onClick={() => setShowExtrema((current) => !current)}
          >
            <span className="sky-tracking-extrema-dots" aria-hidden="true">
              <i className="is-max" />
              <i className="is-min" />
            </span>
            Min / Max
          </button>
        )}
        {hasTrend && (
          <button
            type="button"
            className={`sky-tracking-trend-toggle${showTrend ? ' is-active' : ''}`}
            aria-pressed={showTrend}
            onClick={() => setShowTrend((current) => !current)}
          >
            <span className="sky-tracking-trend-swatch" aria-hidden="true" />
            7-day average
          </button>
        )}
      </>
    ) : undefined

  return (
    <div className="sky-tracking-plot">
      <TimeSeriesChart
        rows={rows}
        variant={sum ? 'bars' : 'area'}
        yDomain={[scale.low, scale.high]}
        formatYAxis={formatYAxis}
        seriesLabel={seriesLabel}
        showTrend={!sum && hasTrend && showTrend}
        showExtrema={!sum && hasExtrema && showExtrema}
        enableBrush
        height={272}
        marginLeft={marginLeft}
        ariaLabel={ariaLabel}
        controls={chartControls}
        onVisibleRangeChange={onVisibleRangeChange}
      />
    </div>
  )
}
