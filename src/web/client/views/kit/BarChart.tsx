import { Bar, BarChart as BklitBarChart, BarXAxis, ChartTooltip, Grid, waterfallData, YAxis } from '@bklit/ui'
import { useMemo } from 'react'
import { formatNumber, formatUsd, formatUsdExact } from './format.ts'

export interface BarDatum {
  label: string
  fullLabel?: string
  value: number
  kind?: 'total' | 'delta'
}

export interface BarChartProps {
  data: readonly BarDatum[]
  mode?: 'bar' | 'waterfall'
  format?: 'usd' | 'number' | 'percent'
  height?: number
  caption?: string
}

const INSTANT = { duration: 0 }

function formatter(format: 'usd' | 'number' | 'percent', exact: boolean) {
  if (format === 'usd') return exact ? formatUsdExact : formatUsd
  if (format === 'percent') return (value: number) => `${value.toFixed(1)}%`
  return formatNumber
}

export function BarChart({ data, mode = 'bar', format = 'usd', height = 240, caption }: BarChartProps) {
  const axisFmt = formatter(format, false)
  const tipFmt = formatter(format, true)

  const waterfallRows = useMemo(() => {
    if (mode !== 'waterfall') return []
    return waterfallData(
      data.map((row) => ({
        label: row.label,
        fullLabel: row.fullLabel ?? row.label,
        value: row.value,
        kind: row.kind ?? 'delta',
      })),
      {
        colors: {
          increase: 'var(--chart-positive)',
          decrease: 'var(--chart-negative)',
          total: 'var(--chart-1)',
        },
      },
    )
  }, [data, mode])

  const barRows = useMemo<Record<string, unknown>[]>(
    () => data.map((row) => ({ label: row.label, fullLabel: row.fullLabel ?? row.label, value: row.value })),
    [data],
  )

  if (!data.length) return null

  return (
    <div className="sky-vk-chart">
      <div className="sky-vk-chart-box" style={{ height }}>
        {mode === 'waterfall' ? (
          <BklitBarChart
            data={waterfallRows}
            xDataKey="label"
            aspectRatio=""
            className="sky-vk-chart-fill"
            margin={{ top: 16, right: 18, bottom: 32, left: 60 }}
            barGap={0.28}
            animationDuration={0}
            enterTransition={INSTANT}
          >
            <Grid horizontal fadeHorizontal numTicksRows={4} />
            <Bar
              baseKey="waterfallStart"
              dataKey="waterfallEnd"
              colorKey="waterfallColor"
              lineCap={6}
              animate={false}
            />
            <YAxis numTicks={4} formatValue={axisFmt} />
            <BarXAxis showAllLabels />
            <ChartTooltip
              showDatePill={false}
              rows={(point) => {
                const delta = Number(point.waterfallEnd) - Number(point.waterfallStart)
                return String(point.waterfallKind) === 'total'
                  ? [
                      {
                        color: String(point.waterfallColor),
                        label: String(point.fullLabel),
                        value: tipFmt(Number(point.waterfallEnd)),
                      },
                    ]
                  : [
                      {
                        color: String(point.waterfallColor),
                        label: String(point.fullLabel),
                        value: `${delta >= 0 ? '+' : ''}${axisFmt(delta)}`,
                      },
                    ]
              }}
            />
          </BklitBarChart>
        ) : (
          <BklitBarChart
            data={barRows}
            xDataKey="label"
            aspectRatio=""
            className="sky-vk-chart-fill"
            margin={{ top: 16, right: 18, bottom: 32, left: 60 }}
            barGap={0.28}
            animationDuration={0}
            enterTransition={INSTANT}
          >
            <Grid horizontal fadeHorizontal numTicksRows={4} />
            <Bar dataKey="value" fill="var(--chart-1)" lineCap={6} animate={false} />
            <YAxis numTicks={4} formatValue={axisFmt} />
            <BarXAxis showAllLabels />
            <ChartTooltip
              showDatePill={false}
              rows={(point) => [
                {
                  color: 'var(--chart-1)',
                  label: String(point.fullLabel ?? point.label),
                  value: tipFmt(Number(point.value)),
                },
              ]}
            />
          </BklitBarChart>
        )}
      </div>
      {caption && <p className="sky-vk-chart-cap">{caption}</p>}
    </div>
  )
}
