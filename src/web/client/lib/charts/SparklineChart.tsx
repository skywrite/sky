import { AreaSparkline, BarSparkline } from '@bklit/ui'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

export interface SparklinePoint {
  date: string
  value: number | null
}

/**
 * Compact 64px card sparkline backed by @bklit/ui.
 *
 * Preserves null gaps, supports floating or zero-anchored domains, passes the
 * synchronously measured container width for instant first paint, and renders
 * isolated single-day observations as crisp dots without degenerate vertical
 * area needles.
 */
export function SparklineChart({
  data,
  variant,
  yDomain,
  height = 64,
  color = 'var(--chart-1)',
  ariaLabel,
  interactive = false,
}: {
  data: readonly SparklinePoint[]
  variant: 'area' | 'bars'
  yDomain: [number, number]
  height?: number
  color?: string
  ariaLabel: string
  interactive?: boolean
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [measuredWidth, setMeasuredWidth] = useState(0)

  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const next = Math.round(el.clientWidth)
      if (next > 0) setMeasuredWidth(next)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { barRows, connectedAreaRows, isolated, hasConnectedRun, zeroBars } = useMemo(() => {
    const barRows = data.map((point) => ({ date: point.date, value: point.value }))
    const isolated: Array<{ index: number; value: number }> = []
    const zeroBars: number[] = []
    let hasConnectedRun = false

    const connectedAreaRows = data.map((point, index) => {
      const value = point.value
      if (value === null || !Number.isFinite(value)) {
        return { date: point.date, value: null }
      }
      if (variant === 'bars') {
        if (value === 0) zeroBars.push(index)
        return { date: point.date, value }
      }
      const prev = data[index - 1]?.value
      const next = data[index + 1]?.value
      const hasNeighbor =
        (prev !== null && prev !== undefined && Number.isFinite(prev)) ||
        (next !== null && next !== undefined && Number.isFinite(next))
      if (!hasNeighbor) {
        isolated.push({ index, value })
        // Omit 1-point islands from AreaSparkline so d3.area never draws a 0-width hairline needle.
        return { date: point.date, value: null }
      }
      hasConnectedRun = true
      return { date: point.date, value }
    })

    return { barRows, connectedAreaRows, isolated, hasConnectedRun, zeroBars }
  }, [data, variant])

  const pad = variant === 'bars' ? 2 : 5
  const overlayWidth = measuredWidth
  const innerW = Math.max(0, overlayWidth - pad * 2)
  const innerH = Math.max(1, height - pad * 2)
  const [d0, d1] = yDomain
  const span = d1 - d0 || 1
  const yOf = (value: number) => pad + innerH - ((value - d0) / span) * innerH
  const xPoint = (index: number) => (data.length <= 1 ? pad + innerW / 2 : pad + (index / (data.length - 1)) * innerW)
  const bandW = data.length > 0 ? innerW / data.length : 0
  const barW = Math.max(2, bandW - 2)
  const baselineY = yOf(Math.min(Math.max(0, d0), d1))

  return (
    <div ref={hostRef} className="sky-chart-spark" style={{ height }}>
      {variant === 'bars' ? (
        <BarSparkline
          data={barRows}
          dataKey="value"
          width={measuredWidth > 0 ? measuredWidth : undefined}
          height={height}
          padding={pad}
          yDomain={yDomain}
          color={color}
          barGap={2}
          barRadius={2}
          interactive={interactive}
          animate={false}
          aria-label={ariaLabel}
        />
      ) : (
        <AreaSparkline
          data={connectedAreaRows}
          dataKey="value"
          width={measuredWidth > 0 ? measuredWidth : undefined}
          height={height}
          padding={pad}
          yDomain={yDomain}
          color={color}
          curve="monotone"
          strokeWidth={2}
          fillOpacity={0.2}
          endDot={hasConnectedRun}
          interactive={interactive}
          animate={false}
          aria-label={ariaLabel}
        />
      )}

      {overlayWidth > 0 && isolated.length > 0 && (
        <svg
          className="sky-chart-spark-overlay"
          width={overlayWidth}
          height={height}
          viewBox={`0 0 ${overlayWidth} ${height}`}
          aria-hidden="true"
        >
          {isolated.map((item) => (
            <circle
              key={item.index}
              cx={xPoint(item.index)}
              cy={yOf(item.value)}
              r={3}
              fill={color}
              stroke="var(--sky-bg)"
              strokeWidth={1.5}
            />
          ))}
        </svg>
      )}

      {overlayWidth > 0 && zeroBars.length > 0 && (
        <svg
          className="sky-chart-spark-overlay"
          width={overlayWidth}
          height={height}
          viewBox={`0 0 ${overlayWidth} ${height}`}
          aria-hidden="true"
        >
          {zeroBars.map((index) => (
            <rect
              key={index}
              className="sky-tracking-bar"
              x={pad + bandW * (index + 0.5) - barW / 2}
              y={Math.max(pad, baselineY - 2)}
              width={barW}
              height={2}
              rx={1}
              fill={color}
              opacity={0.7}
            />
          ))}
        </svg>
      )}
    </div>
  )
}
