import { tool } from 'ai'
import { z } from 'zod'
import type { AssignmentWorkspace } from '#lib/workstreams/assignmentWorkspace.ts'
import { AppSlug, type AppsStore, inspectSlideDeckCode, SkyAppInput, slugifyAppTitle } from './apps.ts'
import { compileView } from './compile.ts'
import { resolveViewData, viewBindings, type ViewLookup } from './dataset.ts'
import { type LocalAssetRoots, resolveLocalFile } from './localFiles.ts'
import { AssignmentView, distinctPhotos, type InlineMediaRef, PhotoId, photoRule, workspacePhotos } from './schema.ts'
import { pinWorkspacePhotos } from './workspacePhotos.ts'

const DATASET_VIEW_INSTRUCTIONS = `Use \`datasets\` for named reads, e.g. \`{"runs":{"id":"atlas","op":"query","limit":10},"total":{"id":"orbit","op":"aggregate","fn":"sum","column":"score"}}\`.
Use the IDs from \`dataset_list\`. Each name can reference a different dataset or another query on the same dataset.
Read plain values from \`data.datasets.runs.rows\` and \`data.datasets.total.rows[0].value\`. Check each page's \`matched\` and \`next\`.
Omit \`revision\` for live Apps. Keep static settings in \`data\` and let Sky load the rows.`

export const CHAT_VIEW_INSTRUCTIONS = `## Interactive Views (\`render_view\`)

When a visual chart, trend projection, progress ring, comparison, breakdown, or interactive "what-if" calculator
answers the question faster and clearer than a wall of text, call \`render_view\` with concise TSX exporting
\`default function View({ data })\` importing ONLY from \`'react'\` and \`'@sky/view'\`. Keep your text reply crisp
(1–3 sentences) and let the live visualization carry the numbers.

Available \`@sky/view\` exports:
- Charts: \`TimeSeriesChart\` (\`data: [{ date: "YYYY-MM-DD", label?, ...numbers }]\`, \`series: [{ key, label, color?, dashed?, area? }]\`, \`projection?: [{ date, value }]\`, \`threshold?\`, \`format?: "usd" | "number" | "percent"\`, \`unit?\`, \`height?\`, \`caption?\`), \`BarChart\` (\`data: [{ label, fullLabel?, value, kind?: "total" | "delta" }]\`, \`mode?: "bar" | "waterfall"\`, \`format?\`, \`height?\`, \`caption?\`), \`RingGauge\` (\`items: [{ label, value, target, displayValue?, subtitle?, color? }]\`), \`SankeyChart\` (\`data: { nodes: [{ name }], links: [{ source, target, value }] }\`, \`unit?\`, \`height?\`).
- Interactive Slide Decks: \`SlideDeck\` (\`title?\`, \`defaultTheme?: "keynote" | "editorial" | "sky" | "<custom-theme-slug>"\`), \`Slide\` (\`kicker?\`, \`title?\`, \`subtitle?\`, \`badge?\`, \`callout?\`, \`calloutTone?\`, \`layout?: "cover" | "chart" | "split" | "content" | "decision"\`, \`notes?: string | string[]\`, \`aside?\`, \`backgroundImageId?\`, \`backgroundOverlay?\`, \`backgroundPosition?\`), \`SlideMedia\` (\`id\`, \`alt?\`, \`caption?\`, \`fit?: "cover" | "contain"\`, \`aspectRatio?\`, \`position?\`), \`SlideMetrics\` (\`items: [{ label, value, tone?, note? }]\`), \`useDeckState(key, initial)\` (syncs interactive sliders/toggles live between Presenter Console, Audience Stage, and PDF export). Whenever the owner asks for slides, a deck, or a presentation, wrap the slides in \`SlideDeck\` — Sky automatically saves the deck to Sky Made and enables Pop out, Present mode, Grid overview, slide-level editing, and vector 16:9 Export PDF.
- Local & generated images: pass optional \`images: [{ id, path, alt? }]\` (local PNG, JPG, WebP, or SVG paths from the notebook, attachments, Desktop, or \`ai_image\`) and reference them by \`id\` inside \`<SlideMedia id="..." />\`, \`<Slide backgroundImageId="..." />\`, or \`<PhotoFocus photoId="..." />\`. Never embed remote \`http(s)://\` image URLs or \`fetch()\`.
- Decision & summary primitives: \`MetricStrip\`, \`Inspectable\`, \`OptionCards\`, \`DecisionList\`, \`OrderSummary\`, \`PhotoFocus\`, \`ReviewDeck\`.
- Layout & controls: \`Stack\`, \`Group\`, \`SimpleGrid\`, \`Divider\`, \`Card\`, \`Text\`, \`Title\`, \`Badge\`, \`Alert\`, \`SegmentedControl\`, \`Slider\`, \`NumberInput\`, \`TextInput\`, \`Switch\`, \`formatUsd\`, \`formatUsdExact\`, \`formatNumber\`, \`useSkyView\`.
- \`data\` must be a valid JSON string (optional). Never embed remote image URLs or \`fetch()\`. If the owner edits a view in Split Canvas, call \`render_view\` again with the updated TSX/data so the live canvas updates in place.

${DATASET_VIEW_INSTRUCTIONS}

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

When the owner asks for a persistent dashboard, coaching cockpit, tracker, gallery, or ongoing workbench they can
reopen anytime (or when you refresh a standing App you maintain during Heartbeat or Work), call \`save_app\` with a
stable URL \`slug\` (lowercase letters/numbers/hyphens, e.g. \`"weekly-training-cockpit"\`), \`title\`, short \`summary\`,
\`code\` (\`@sky/view\` TSX), optional JSON \`data\`, optional live \`datasets\` queries, and optional \`photos\` /
\`workspacePhotos\`. Re-calling \`save_app\` with the same \`slug\` refreshes the live App in place without duplicates.

Design Living Apps for daily scanability:
- Lead with a \`MetricStrip\` (3–4 headline numbers) and \`RingGauge\` for daily/weekly targets.
- Back trends with live \`datasets\` queries (omitting \`revision\`) so the chart updates automatically whenever new rows arrive, and pair actuals with an interactive \`Slider\` or \`SegmentedControl\` what-if projection.
- Include a compact \`DecisionList\` or \`OptionCards\` calling \`useSkyView().setAnswer(...)\` when the owner should send weekly adjustments or check-in choices straight back to your assignment.

${DATASET_VIEW_INSTRUCTIONS}
Sky reruns each query under your current access when the owner opens or refreshes the App.

Example (Living Coaching Cockpit backed by a live dataset + weekly check-in):
\`\`\`tsx
import { useMemo, useState } from 'react'
import { DecisionList, MetricStrip, RingGauge, Slider, Stack, Text, TimeSeriesChart, useSkyView } from '@sky/view'

export default function View({ data }) {
  const { setAnswer, clearAnswer } = useSkyView()
  const [paceAdjust, setPaceAdjust] = useState(0)
  const [choices, setChoices] = useState({})
  const rows = data.datasets?.metrics?.rows ?? data.fallbackRows ?? []

  const projection = useMemo(() => {
    const last = rows[rows.length - 1]
    if (!last) return []
    const weeklyStep = data.baseWeeklyDelta + paceAdjust * 0.1
    return [
      { date: last.date, value: last.trend },
      { date: data.horizons[0], value: Number((last.trend + weeklyStep * 4).toFixed(1)) },
      { date: data.horizons[1], value: Number((last.trend + weeklyStep * 8).toFixed(1)) },
    ]
  }, [rows, paceAdjust, data.baseWeeklyDelta, data.horizons])

  const onChoice = (id, value) => {
    const next = { ...choices, [id]: value }
    setChoices(next)
    const picked = Object.entries(next).filter(([, v]) => Boolean(v))
    if (!picked.length) return clearAnswer()
    setAnswer({
      label: \`Send \${picked.length} check-in \${picked.length === 1 ? 'note' : 'notes'}\`,
      text: picked.map(([k, v]) => \`\${k}: \${v}\`).join('\\n'),
      ready: true,
    })
  }

  return (
    <Stack gap="md">
      <MetricStrip items={data.metrics} />
      <RingGauge items={data.rings} />
      <Stack gap={4}>
        <Text size="xs" c="dimmed">Weekly adjustment: {paceAdjust >= 0 ? \`+\${paceAdjust}\` : paceAdjust} units</Text>
        <Slider min={-5} max={5} step={1} value={paceAdjust} onChange={setPaceAdjust} />
      </Stack>
      <TimeSeriesChart
        data={rows}
        series={[{ key: 'trend', label: '7-day trend' }]}
        projection={projection}
        threshold={data.target}
        format="number"
        unit={data.unit}
        height={220}
      />
      <DecisionList items={data.checkIn} choices={choices} onChange={onChoice} />
    </Stack>
  )
}
\`\`\``

const RenderViewImageInput = z.strictObject({
  id: PhotoId.describe('Short identifier referenced in <SlideMedia id="..." /> or <Slide backgroundImageId="..." />.'),
  path: z.string().trim().min(1).max(600).describe('Local path to a PNG, JPG, WebP, or SVG image file.'),
  alt: z.string().trim().max(200).optional(),
})

const RenderViewInput = z.strictObject({
  title: z.string().trim().min(1).max(120),
  code: AssignmentView.shape.code,
  data: AssignmentView.shape.data,
  ...viewBindings.shape,
  images: z.array(RenderViewImageInput).max(24).optional(),
})

export { inspectSlideDeckCode }

export type RenderViewOutput = {
  ok: true
  view: {
    title: string
    code: string
    data?: string
    dataset?: z.infer<typeof viewBindings>['dataset']
    datasets?: z.infer<typeof viewBindings>['datasets']
    inlineMedia?: InlineMediaRef[]
    mediaSlug?: string
  }
  kind?: 'slides'
  slug?: string
  url?: string
  action?: 'created' | 'updated'
  slideCount?: number
  warnings?: string[]
}

export function createRenderViewTool(
  onRendered?: (view: RenderViewOutput['view']) => void,
  lookup?: ViewLookup,
  keepBinding = false,
  apps?: AppsStore,
  roots?: LocalAssetRoots,
) {
  return tool({
    description:
      'Render an interactive React visualization inline in the conversation using @sky/view (charts, projections, progress rings, comparisons, slide decks, or calculators). Compiles and validates TSX before showing.',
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
      if (input.dataset || input.datasets) {
        const result = await resolveViewData(input, lookup, options.abortSignal)
        if (!result.ok) return result
        data = JSON.stringify(result.data)
        if (!AssignmentView.shape.data.safeParse(data).success)
          return { ok: false as const, error: 'Select fewer rows or columns to fit this view.' }
      }

      const warnings: string[] = []
      const resolvedImages: Array<{ id: string; sourcePath: string; alt?: string }> = []
      if (input.images?.length) {
        const seen = new Set<string>()
        for (const img of input.images) {
          if (seen.has(img.id)) continue
          seen.add(img.id)
          const found = await resolveLocalFile(img.path, roots ?? {})
          if (!found) {
            warnings.push(`Image “${img.id}” was not found at ${img.path}.`)
            continue
          }
          resolvedImages.push({ id: img.id, sourcePath: found, ...(img.alt && { alt: img.alt }) })
        }
      }

      const baseView: RenderViewOutput['view'] = {
        title: input.title,
        code: input.code,
        ...(data !== undefined && { data }),
        ...(keepBinding && viewBindings.parse(input)),
      }

      let deckMeta:
        | { kind: 'slides'; slug: string; url: string; action: 'created' | 'updated'; slideCount?: number }
        | undefined
      const deck = inspectSlideDeckCode(input.code)
      if (apps && deck.isDeck) {
        try {
          const targetSlug = slugifyAppTitle(input.title)
          const existed = Boolean(await apps.get(targetSlug))
          const saved = await apps.save({
            slug: targetSlug,
            kind: 'slides',
            ...baseView,
            ownerName: 'Sky',
            source: 'chat',
          })
          if (resolvedImages.length && apps.filesDir) {
            for (const img of resolvedImages) {
              try {
                await apps.addMediaFromPath(saved.slug, img)
              } catch (err) {
                warnings.push(
                  `Image “${img.id}” skipped: ${err instanceof Error ? err.message : 'could not attach file.'}`,
                )
              }
            }
            baseView.mediaSlug = saved.slug
          }
          deckMeta = {
            kind: 'slides',
            slug: saved.slug,
            url: `/slides/${encodeURIComponent(saved.slug)}`,
            action: existed ? 'updated' : 'created',
            ...(deck.slideCount >= 2 && { slideCount: deck.slideCount }),
          }
        } catch {
          // Non-fatal: still render the inline view even if persisting the deck failed.
        }
      } else if (resolvedImages.length && apps?.filesDir) {
        const inlineMedia: InlineMediaRef[] = []
        for (const img of resolvedImages) {
          try {
            inlineMedia.push(await apps.saveInlineMediaFromPath(img))
          } catch (err) {
            warnings.push(`Image “${img.id}” skipped: ${err instanceof Error ? err.message : 'could not attach file.'}`)
          }
        }
        if (inlineMedia.length) baseView.inlineMedia = inlineMedia
      }

      onRendered?.(baseView)

      return {
        ok: true as const,
        view: baseView,
        ...deckMeta,
        ...(warnings.length > 0 && { warnings }),
      }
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
    ...viewBindings.shape,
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
