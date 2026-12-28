import { tool } from 'ai'
import { z } from 'zod'
import { viewQuery, type ViewQuery } from '#lib/datasets/protocol.ts'
import type { AssignmentWorkspace } from '#lib/workstreams/assignmentWorkspace.ts'
import { AppSlug, type AppsStore, SkyAppInput } from './apps.ts'
import { compileView } from './compile.ts'
import { viewData, type ViewLookup } from './dataset.ts'
import { AssignmentView, distinctPhotos, photoRule, workspacePhotos } from './schema.ts'
import { pinWorkspacePhotos } from './workspacePhotos.ts'

export const CHAT_VIEW_INSTRUCTIONS = `## Interactive Views (\`render_view\`)

When a visual chart, trend projection, progress ring, comparison, breakdown, or interactive "what-if" calculator
answers the question faster and clearer than a wall of text, call \`render_view\` with concise TSX exporting
\`default function View({ data })\` importing ONLY from \`'react'\` and \`'@sky/view'\`. Keep your text reply crisp
(1–3 sentences) and let the live visualization carry the numbers.

Available \`@sky/view\` exports:
- Charts: \`TimeSeriesChart\` (\`data: [{ date: "YYYY-MM-DD", label?, ...numbers }]\`, \`series: [{ key, label, color?, dashed?, area? }]\`, \`projection?: [{ date, value }]\`, \`threshold?\`, \`format?: "usd" | "number" | "percent"\`, \`unit?\`, \`height?\`, \`caption?\`), \`BarChart\` (\`data: [{ label, fullLabel?, value, kind?: "total" | "delta" }]\`, \`mode?: "bar" | "waterfall"\`, \`format?\`, \`height?\`, \`caption?\`), \`RingGauge\` (\`items: [{ label, value, target, displayValue?, subtitle?, color? }]\`), \`SankeyChart\` (\`data: { nodes: [{ name }], links: [{ source, target, value }] }\`, \`unit?\`, \`height?\`).
- Interactive Slide Decks: \`SlideDeck\` (\`title?\`, \`defaultTheme?: "keynote" | "editorial" | "sky"\`), \`Slide\` (\`kicker?\`, \`title?\`, \`subtitle?\`, \`badge?\`, \`callout?\`, \`calloutTone?\`, \`layout?: "cover" | "chart" | "split" | "content" | "decision"\`, \`notes?: string | string[]\`, \`aside?\`), \`SlideMetrics\` (\`items: [{ label, value, tone?, note? }]\`), \`useDeckState(key, initial)\` (syncs interactive sliders/toggles live between Presenter Console, Audience Stage, and PDF export). Whenever the owner asks for slides, a deck, or a presentation, wrap the slides in \`SlideDeck\` — Sky automatically enables Present mode, Grid overview, Export SVG, and vector 16:9 Export PDF.
- Decision & summary primitives: \`MetricStrip\`, \`Inspectable\`, \`OptionCards\`, \`DecisionList\`, \`OrderSummary\`, \`PhotoFocus\`, \`ReviewDeck\`.
- Layout & controls: \`Stack\`, \`Group\`, \`SimpleGrid\`, \`Divider\`, \`Card\`, \`Text\`, \`Title\`, \`Badge\`, \`Alert\`, \`SegmentedControl\`, \`Slider\`, \`NumberInput\`, \`TextInput\`, \`Switch\`, \`formatUsd\`, \`formatUsdExact\`, \`formatNumber\`, \`useSkyView\`.
- \`data\` must be a valid JSON string (optional). Never embed remote image URLs or \`fetch()\`. If the owner edits a view in Split Canvas, call \`render_view\` again with the updated TSX/data so the live canvas updates in place.

Example (\`TimeSeriesChart\` with live projection + \`RingGauge\`):
\`\`\`tsx
import { useMemo, useState } from 'react'
import { MetricStrip, RingGauge, Slider, Stack, Text, TimeSeriesChart } from '@sky/view'

export default function View({ data }) {
  const [extraBurn, setExtraBurn] = useState(0)
  const projection = useMemo(() => {
    const start = data.actuals[data.actuals.length - 1]
    const weeklyDrop = 1.1 + extraBurn / 3500
    return [
      { date: start.date, value: start.trend },
      { date: '2026-05-01', value: Number((start.trend - weeklyDrop * 4).toFixed(1)) },
      { date: '2026-06-01', value: Number((start.trend - weeklyDrop * 8).toFixed(1)) },
    ]
  }, [data.actuals, extraBurn])

  return (
    <Stack gap="md">
      <MetricStrip items={data.metrics} />
      <RingGauge items={data.rings} />
      <Stack gap={4}>
        <Text size="xs" c="dimmed">Extra weekly activity burn: +{extraBurn} kcal</Text>
        <Slider min={0} max={2000} step={250} value={extraBurn} onChange={setExtraBurn} />
      </Stack>
      <TimeSeriesChart
        data={data.actuals}
        series={[{ key: 'trend', label: '7-day trend' }]}
        projection={projection}
        threshold={data.goalWeight}
        format="number"
        unit=" lb"
        height={220}
      />
    </Stack>
  )
}
\`\`\`

Example 2 (Interactive \`SlideDeck\` with live synced controls and charts):
\`\`\`tsx
import { BarChart, SegmentedControl, Slide, SlideDeck, SlideMetrics, Stack, useDeckState } from '@sky/view'

export default function View({ data }) {
  const [plan, setPlan] = useDeckState('plan', 'two-feb')
  const headroom = plan === 'hold' ? '+$920k' : '+$484k'

  return (
    <SlideDeck title={data.title} defaultTheme="keynote">
      <Slide
        layout="cover"
        kicker="Q1 Operating Plan"
        badge="Live Interactive Deck"
        title={data.title}
        subtitle="Cash Outlook & Hiring Decision"
        notes={['Set the frame in 20 seconds: Q4 closed cash-flow positive.']}
      >
        <SlideMetrics
          items={[
            { label: 'Cash on hand', value: '$2.28M' },
            { label: 'Q4 MRR growth', value: '+18.2%', tone: 'positive' },
            { label: 'Reserve buffer', value: headroom, tone: 'positive' },
          ]}
        />
      </Slide>
      <Slide
        layout="chart"
        kicker="01 · Cash Bridge"
        title="Q4 grew cash by $42k"
        subtitle="First net-positive operating quarter."
        callout="+$42k"
        calloutTone="positive"
        notes={['Highlight that SaaS plus Enterprise covered total spend.']}
      >
        <Stack gap="sm">
          <SegmentedControl
            size="xs"
            value={plan}
            onChange={setPlan}
            data={[
              { label: 'Hold hiring', value: 'hold' },
              { label: '2 hires · Feb', value: 'two-feb' },
            ]}
          />
          <BarChart data={data.bridge} mode="waterfall" format="usd" height={240} />
        </Stack>
      </Slide>
    </SlideDeck>
  )
}
\`\`\``

export const SAVE_APP_INSTRUCTIONS = `## Living Apps (\`save_app\`)

When the owner asks for a persistent dashboard, tracker, gallery, or ongoing workbench they can reopen anytime
(or when you refresh a standing App you maintain during Heartbeat or Work), call \`save_app\` with a stable URL
\`slug\` (lowercase letters/numbers/hyphens, e.g. \`"weekly-cut-cockpit"\`), \`title\`, short \`summary\`, \`code\`
(\`@sky/view\` TSX), optional JSON \`data\`, and optional linked-folder \`photos\`. Re-calling \`save_app\` with the
same \`slug\` refreshes the live App in place without creating duplicates.`

const RenderViewInput = z.strictObject({
  title: z.string().trim().min(1).max(120),
  code: AssignmentView.shape.code,
  data: AssignmentView.shape.data,
  dataset: viewQuery
    .optional()
    .describe(
      'Optional query or aggregate. Use data.dataset.rows (plain values), matched and next. Apps refresh on open. Omit revision for live data.',
    ),
})

export type RenderViewOutput = {
  ok: true
  view: {
    title: string
    code: string
    data?: string
    dataset?: ViewQuery
  }
}

export function createRenderViewTool(
  onRendered?: (view: RenderViewOutput['view']) => void,
  lookup?: ViewLookup,
  keepBinding = false,
) {
  return tool({
    description:
      'Render an interactive React visualization inline in the conversation using @sky/view (charts, projections, progress rings, comparisons, or calculators). Compiles and validates TSX before showing.',
    inputSchema: RenderViewInput,
    execute: async (input, options) => {
      const compiled = await compileView(input.code)
      if (!compiled.ok) {
        return {
          ok: false as const,
          error: `View failed to compile: ${compiled.error} Fix the TSX imports/syntax and retry.`,
        }
      }
      let data = input.data
      if (input.dataset) {
        const original = data ? JSON.parse(data) : {}
        try {
          const dataset = await viewData(lookup, input.dataset, options.abortSignal)
          data = JSON.stringify({
            ...(original && typeof original === 'object' && !Array.isArray(original) ? original : { value: original }),
            dataset,
          })
          if (!AssignmentView.shape.data.safeParse(data).success)
            return { ok: false as const, error: 'Select fewer rows or columns to fit this view.' }
        } catch {
          return { ok: false as const, error: 'Check the dataset query and access in Datasets.' }
        }
      }
      const view = {
        title: input.title,
        code: input.code,
        ...(data !== undefined && { data }),
        ...(keepBinding && input.dataset && { dataset: input.dataset }),
      }
      onRendered?.(view)
      return { ok: true as const, view }
    },
  })
}

const SaveAppToolInput = z
  .strictObject({
    slug: AppSlug,
    title: SkyAppInput.shape.title,
    summary: SkyAppInput.shape.summary,
    code: AssignmentView.shape.code,
    data: AssignmentView.shape.data,
    dataset: viewQuery
      .optional()
      .describe(
        'Optional query or aggregate. Use data.dataset.rows (plain values), matched and next. Apps refresh on open. Omit revision for live data.',
      ),
    photos: AssignmentView.shape.photos,
    workspacePhotos,
  })
  .refine(distinctPhotos, photoRule)

export function createSaveAppTool(
  apps: AppsStore,
  owner: { key: string; name: string },
  onSaved?: (slug: string, title: string) => void,
  work?: { id: string; workspace?: AssignmentWorkspace },
) {
  return tool({
    description:
      'Create or update a persistent Living App on your Apps tab (e.g. a dashboard, tracker, or visual workbench) using @sky/view TSX and JSON data. Reuse the same slug to refresh an existing app.',
    inputSchema: SaveAppToolInput,
    execute: async (input) => {
      const compiled = await compileView(input.code)
      if (!compiled.ok) {
        return {
          ok: false as const,
          error: `App view failed to compile: ${compiled.error} Fix the TSX and retry.`,
        }
      }
      const { workspacePhotos: refs, ...fields } = input
      const error = await pinWorkspacePhotos(refs, work?.workspace)
      if (error) return { ok: false as const, error }
      const existing = await apps.get(input.slug)
      if (existing?.work && existing.work.id !== work?.id)
        return {
          ok: false as const,
          error: 'This app belongs to another assignment. Refresh it there or choose a different slug.',
        }
      const saved = await apps.save(
        {
          ...fields,
          ownerKey: owner.key,
          ownerName: owner.name,
          source: 'agent',
        },
        work && { id: work.id, workspacePhotos: refs },
      )
      onSaved?.(saved.slug, saved.title)
      return {
        ok: true as const,
        slug: saved.slug,
        title: saved.title,
        revision: saved.revision,
      }
    },
  })
}
