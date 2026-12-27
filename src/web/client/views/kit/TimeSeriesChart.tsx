import { Area, ChartTooltip, ComposedChart, Grid, Line, ReferenceArea, XAxis, YAxis } from '@bklit/ui'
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

export interface TimeSeriesChartProps {
  data: readonly TimeSeriesPoint[]
  series: readonly TimeSeriesSpec[]
  threshold?: number
  yDomain?: readonly [number, number]
  format?: 'usd' | 'number' | 'percent'
  height?: number
  caption?: string
}

const INSTANT = { duration: 0 }
const PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)']

function formatter(format: 'usd' | 'number' | 'percent', exact: boolean) {
  if (format === 'usd') return exact ? formatUsdExact : formatUsd
  if (format === 'percent') return (value: number) => `${value.toFixed(1)}%`
  return formatNumber
}

export function TimeSeriesChart({
  data,
  series,
  threshold,
  yDomain,
  format = 'usd',
  height = 240,
  caption,
}: TimeSeriesChartProps) {
  const prepared = useMemo(
    () =>
      data.map((row) => ({
        ...row,
        chartDate: plainDateToChartDate(row.date),
      })),
    [data],
  )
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
    if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 100]
    if (min === max) return [Math.min(0, min), max + 10]
    const pad = (max - min) * 0.12
    return [min >= 0 && min - pad < 0 ? 0 : Math.floor(min - pad), Math.ceil(max + pad)]
  }, [data, series, threshold, yDomain])

  const yDomains = useMemo(() => ({ left: computedDomain }), [computedDomain])
  const axisFmt = formatter(format, false)
  const tipFmt = formatter(format, true)

  if (!prepared.length || !series.length) return null

  return (
    <div className="sky-vk-chart">
      <ComposedChart
        data={prepared}
        xDataKey="chartDate"
        aspectRatio=""
        style={{ height }}
        margin={{ top: 16, right: 20, bottom: 32, left: 64 }}
        yDomains={yDomains}
        animationDuration={0}
        enterTransition={INSTANT}
      >
        <Grid horizontal fadeHorizontal numTicksRows={4} />
        {threshold !== undefined && (
          <ReferenceArea
            y1={computedDomain[0]}
            y2={threshold}
            fill="var(--chart-negative)"
            fillOpacity={0.08}
            stroke="var(--chart-negative)"
            strokeStyle="dashed"
            strokeWidth={1}
          />
        )}
        {series.map((s, idx) => {
          const stroke = s.color ?? PALETTE[idx % PALETTE.length]!
          if (s.area !== false && !s.dashed && idx === 0) {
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
              strokeWidth={s.dashed ? 1.8 : 2.2}
              strokeDasharray={s.dashed ? '4 4' : undefined}
              curve={curveMonotoneX}
              fadeEdges={false}
              showHighlight={!s.dashed}
              animate={false}
            />
          )
        })}
        <YAxis numTicks={4} formatValue={axisFmt} />
        <XAxis numTicks={Math.min(8, labels.length)} labels={labels} />
        <ChartTooltip
          datePillVariant="glass"
          dateLabels={labels}
          rows={(point) =>
            series.map((s, idx) => ({
              color: s.color ?? PALETTE[idx % PALETTE.length]!,
              label: s.label,
              value: tipFmt(Number(point[s.key])),
            }))
          }
        />
      </ComposedChart>
      {caption && <p className="sky-vk-chart-cap">{caption}</p>}
    </div>
  )
}
