import { SankeyChart as BklitSankeyChart, SankeyLink, SankeyNode, SankeyTooltip } from '@bklit/ui'

export interface SankeyDatum {
  nodes: Array<{ name: string }>
  links: Array<{ source: number; target: number; value: number }>
}

export interface SankeyChartProps {
  data: SankeyDatum
  unit?: string
  height?: number
  caption?: string
}

const INSTANT = { duration: 0 }
const PALETTE = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-1)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--sky-dim)',
  'var(--chart-positive)',
]

export function SankeyChart({ data, unit = '', height = 260, caption }: SankeyChartProps) {
  if (!data.nodes.length || !data.links.length) return null
  return (
    <div className="sky-vk-chart">
      <div className="sky-vk-chart-box" style={{ height }}>
        <BklitSankeyChart
          data={data}
          aspectRatio=""
          className="sky-vk-chart-fill"
          margin={{ top: 12, right: 160, bottom: 12, left: 145 }}
          nodeWidth={13}
          nodePadding={16}
          animationDuration={0}
          enterTransition={INSTANT}
        >
          <SankeyLink useGradient strokeOpacity={0.44} getNodeColor={(_, i) => PALETTE[i % PALETTE.length]!} />
          <SankeyNode lineCap={5} showValueLabels={false} getNodeColor={(_, i) => PALETTE[i % PALETTE.length]!} />
          <SankeyTooltip formatValue={(v) => `${v.toLocaleString('en-US')}${unit}`} />
        </BklitSankeyChart>
      </div>
      {caption && <p className="sky-vk-chart-cap">{caption}</p>}
    </div>
  )
}
