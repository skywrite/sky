import { tool } from 'ai'
import { z } from 'zod'
import { type AppsStore, type DeckEdits, inspectSlideDeckCode, slugifyAppTitle } from './apps.ts'
import { compileView } from './compile.ts'
import { resolveViewData, viewBindings, type ViewLookup } from './dataset.ts'
import { type LocalAssetRoots, resolveLocalFile } from './localFiles.ts'
import { AssignmentView, type InlineMediaRef, PhotoId } from './schema.ts'
import type { DeckReviewReport } from './slideReview.ts'

const DATASET_VIEW_INSTRUCTIONS = `Use \`datasets\` for named reads, e.g. \`{"runs":{"id":"atlas","op":"query","limit":10},"total":{"id":"orbit","op":"aggregate","fn":"sum","column":"score"}}\`.
Use the IDs from \`dataset_list\`. Each name can reference a different dataset or another query on the same dataset.
Read plain values from \`data.datasets.runs.rows\` and \`data.datasets.total.rows[0].value\`. Check each page's \`matched\` and \`next\`.
Omit \`revision\` for current data. Keep static settings in \`data\` and let Sky load the rows.`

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
- When \`render_view\` returns \`visualReview.issues\` on a \`SlideDeck\`, fix every flagged clipping, overlap, or misleading-visual issue and call \`render_view\` once more with the corrected deck (leaving passing slides unchanged) before replying to the owner. Do not narrate internal passing checks; if an issue cannot be fixed cleanly, mention it briefly.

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
  visualReview?: DeckReviewReport
  warnings?: string[]
}

export type RenderViewSlideReviewer = (input: {
  slug?: string
  title: string
  compiled: string
  data: Record<string, unknown>
  photos: Record<string, { src: string; alt?: string }>
  deckEdits?: DeckEdits
  callId?: string
  abortSignal?: AbortSignal
}) => Promise<DeckReviewReport>

export function createRenderViewTool(
  onRendered?: (view: RenderViewOutput['view']) => void,
  lookup?: ViewLookup,
  keepBinding = false,
  apps?: AppsStore,
  roots?: LocalAssetRoots,
  reviewDeck?: RenderViewSlideReviewer,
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
      let savedDeckEdits: DeckEdits | undefined
      const reviewPhotos: Record<string, { src: string; alt?: string }> = {}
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
          }
          const latest = (await apps.get(saved.slug)) ?? saved
          savedDeckEdits = latest.deckEdits
          if (latest.media?.length) {
            baseView.mediaSlug = saved.slug
            if (reviewDeck) {
              await Promise.all(
                latest.media.map(async (asset) => {
                  const src = await apps.readMediaDataUri(saved.slug, asset).catch(() => undefined)
                  if (src) reviewPhotos[asset.id] = { src, ...(asset.alt && { alt: asset.alt }) }
                }),
              )
            }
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

      let visualReview: DeckReviewReport | undefined
      if (deck.isDeck && reviewDeck) {
        let parsedData: Record<string, unknown> = {}
        if (data !== undefined) {
          try {
            const raw = JSON.parse(data) as unknown
            parsedData =
              raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : { value: raw }
          } catch {
            parsedData = {}
          }
        }
        try {
          visualReview = await reviewDeck({
            ...(deckMeta?.slug && { slug: deckMeta.slug }),
            title: input.title,
            compiled: compiled.compiled,
            data: parsedData,
            photos: reviewPhotos,
            ...(savedDeckEdits && { deckEdits: savedDeckEdits }),
            ...(options.toolCallId && { callId: options.toolCallId }),
            abortSignal: options.abortSignal,
          })
        } catch (err) {
          visualReview = {
            status: 'skipped',
            slideCount: deck.slideCount,
            reviewed: 0,
            cached: 0,
            reason: err instanceof Error ? err.message : 'Visual slide review failed.',
          }
        }
      }

      onRendered?.(baseView)

      return {
        ok: true as const,
        view: baseView,
        ...deckMeta,
        ...(visualReview && { visualReview }),
        ...(warnings.length > 0 && { warnings }),
      }
    },
  })
}
