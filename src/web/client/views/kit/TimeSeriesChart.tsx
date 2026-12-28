import { Area, ChartTooltip, ComposedChart, Grid, Line, ProjectionLine, ReferenceArea, XAxis, YAxis } from '@bklit/ui'
import { curveMonotoneX } from 'd3-shape'
import { useMemo } from 'react'
import { plainDateToChartDate } from '../../lib/charts/chartDate.ts'
import { formatNumber, formatUsd, formatUsdExact } from './format.ts'

export interface TimeSeriesSpec {
  key: string
  label: string
  color?: string
  dashed?: boolean
  area?: boolean
}

export interface TimeSeriesPoint {
  date: string
  label?: string
  [key: string]: string | number | undefined
}

export interface ProjectionPoint {
  date: string
  value: number
}

export interface TimeSeriesChartProps {
  data: readonly TimeSeriesPoint[]
  series: readonly TimeSeriesSpec[]
  projection?: readonly ProjectionPoint[]
  projectionColor?: string
  threshold?: number
  yDomain?: readonly [number, number]
  format?: 'usd' | 'number' | 'percent'
  unit?: string
  height?: number
  caption?: string
}

const INSTANT = { duration: 0 }
const PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)']

function formatter(format: 'usd' | 'number' | 'percent', exact: boolean, unit = '') {
  if (format === 'usd') return exact ? formatUsdExact : formatUsd
  if (format === 'percent') return (value: number) => `${value.toFixed(1)}%`
  return (value: number) => `${formatNumber(value)}${unit}`
}

export function TimeSeriesChart({
  data,
  series,
  projection,
  projectionColor = 'var(--chart-2)',
  threshold,
  yDomain,
  format = 'usd',
  unit = '',
  height = 240,
  caption,
}: TimeSeriesChartProps) {
  const labels = useMemo(() => data.map((row) => row.label ?? row.date), [data])
  const computedDomain = useMemo((): [number, number] => {
    if (yDomain) return [yDomain[0], yDomain[1]]
    let min = threshold ?? Infinity
    let max = threshold ?? -Infinity
    for (const row of data) {
      for (const s of series) {
        const val = Number(row[s.key])
        if (Number.isFinite(val)) {
          if (val < min) min = val
          if (val > max) max = val
        }
      }
    }
    if (projection) {
      for (const pt of projection) {
        if (Number.isFinite(pt.value)) {
          if (pt.value < min) min = pt.value
          if (pt.value > max) max = pt.value
        }
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 100]
    if (min === max) return [Math.min(0, min), max + 10]
    const pad = (max - min) * 0.12
    return [min >= 0 && min - pad < 0 ? 0 : Math.floor(min - pad), Math.ceil(max + pad)]
  }, [data, series, projection, threshold, yDomain])

  const hasProjection = Boolean(projection && projection.length >= 2)
  // @bklit/ui's mergeProjectionYDomain resets positive domains to start at 0; shifting by yOffset
  // preserves a zoomed floating domain (e.g. weight trends) while rendering real values on axes/tooltips.
  const yOffset = hasProjection && computedDomain[0] > 0 ? computedDomain[0] : 0

  const prepared = useMemo(
    () =>
      data.map((row) => {
        if (!yOffset) return { ...row, chartDate: plainDateToChartDate(row.date) }
        const shifted: Record<string, unknown> = { ...row, chartDate: plainDateToChartDate(row.date) }
        for (const s of series) {
          const val = Number(row[s.key])
          if (Number.isFinite(val)) shifted[s.key] = val - yOffset
        }
        return shifted
      }),
    [data, series, yOffset],
  )
  const preparedProjection = useMemo(
    () =>
      projection?.length
        ? projection.map((pt) => ({ date: plainDateToChartDate(pt.date), value: pt.value - yOffset }))
        : undefined,
    [projection, yOffset],
  )

  const yDomains = useMemo(
    () => ({
      left: yOffset ? ([-0.01, computedDomain[1] - yOffset] as [number, number]) : computedDomain,
    }),
    [computedDomain, yOffset],
  )
  const axisFmt = formatter(format, false, unit)
  const tipFmt = formatter(format, true, unit)
  const displayAxisFmt = (value: number) => axisFmt(value + yOffset)
  const displayTipFmt = (value: number) => tipFmt(value + yOffset)

  if (!prepared.length || !series.length) return null

  return (
    <div className="sky-vk-chart">
      <ComposedChart
        data={prepared}
        xDataKey="chartDate"
        aspectRatio=""
        style={{ height }}
        margin={{ top: hasProjection ? 24 : 16, right: hasProjection ? 64 : 20, bottom: 32, left: 64 }}
        yDomains={yDomains}
        yDomainTween={false}
        animationDuration={0}
        enterTransition={INSTANT}
      >
        <Grid horizontal fadeHorizontal numTicksRows={4} />
        {threshold !== undefined && !hasProjection && (
          <ReferenceArea
            y1={computedDomain[0] - yOffset}
            y2={threshold - yOffset}
            fill="var(--chart-negative)"
            fillOpacity={0.08}
            stroke="var(--chart-negative)"
            strokeStyle="dashed"
            strokeWidth={1}
          />
        )}
        {series.map((s, idx) => {
          const stroke = s.color ?? PALETTE[idx % PALETTE.length]!
          if (s.area !== false && !s.dashed && idx === 0 && !yOffset) {
            return (
              <Area
                key={s.key}
                dataKey={s.key}
                fill={stroke}
                fillOpacity={0.15}
                stroke={stroke}
                strokeWidth={2.4}
                curve={curveMonotoneX}
                fadeEdges={false}
                animate={false}
              />
            )
          }
          return (
            <Line
              key={s.key}
              dataKey={s.key}
              stroke={stroke}
              strokeWidth={s.dashed ? 1.8 : 2.4}
              strokeDasharray={s.dashed ? '4 4' : undefined}
              curve={curveMonotoneX}
              fadeEdges={false}
              showHighlight={!s.dashed}
              animate={false}
            />
          )
        })}
        {hasProjection && preparedProjection && (
          <ProjectionLine
            data={preparedProjection}
            stroke={projectionColor}
            strokeWidth={2.4}
            strokeDasharray="6,4"
            areaFill="pattern"
            areaPattern="diagonal-up"
            areaColor={projectionColor}
            areaOpacity={0.22}
            areaFadeBottom={85}
            target={threshold !== undefined ? threshold - yOffset : undefined}
            targetStroke="var(--chart-negative)"
            targetStrokeOpacity={0.75}
            showEndMarker
            showEndLabel
            formatEndLabel={displayAxisFmt}
            showGuides
          />
        )}
        <YAxis numTicks={4} formatValue={displayAxisFmt} />
        {hasProjection ? (
          <XAxis tickMode="domain" numTicks={5} />
        ) : (
          <XAxis numTicks={Math.min(8, labels.length)} labels={labels} />
        )}
        <ChartTooltip
          datePillVariant="glass"
          dateLabels={labels}
          rows={(point) =>
            series.map((s, idx) => ({
              color: s.color ?? PALETTE[idx % PALETTE.length]!,
              label: s.label,
              value: displayTipFmt(Number(point[s.key])),
            }))
          }
        />
      </ComposedChart>
      {caption && <p className="sky-vk-chart-cap">{caption}</p>}
    </div>
  )
}
