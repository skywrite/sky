import { stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { tool } from 'ai'
import { z } from 'zod'
import {
  BUILTIN_THEMES,
  CssColor,
  CssGradient,
  CustomThemeSlug,
  FontStack,
  LogoPosition,
  type SlideThemeRecord,
  type ThemesStore,
} from './themes.ts'

export const SLIDE_THEME_INSTRUCTIONS = `## Custom Slide Themes (\`save_theme\`, \`list_themes\`)

When the owner asks to create, refine, or inspect a reusable visual theme for Sky Slides (for example from a brand guide,
existing presentation, screenshot, or website):
- Call \`list_themes\` first when refining or checking existing themes.
- Call \`save_theme\` with a cohesive, high-contrast palette (\`bg\`, optional \`bgGradient\`, \`surface\`, \`card\`, \`border\`, \`fg\`, \`muted\`, \`accent\`, optional \`accentSecondary\`, \`ambientGlow\`), typography (\`headingFont\`, optional \`bodyFont\`), 3–5 distinct \`chartColors\`, \`positive\` / \`negative\` tones, optional \`logoPath\` (local SVG/PNG/WebP/JPG file), optional \`fontPaths\` (local \`.woff2\`/\`.woff\`/\`.ttf\`/\`.otf\` files), and optional \`footerText\`.
- \`save_theme\` saves the theme permanently and automatically renders a live 3-slide preview card right in the chat so the owner can judge contrast, typography, charts, and logo placement and refine conversationally.
- When building any slide deck via \`render_view\`, check the saved themes list in reference data and pass \`defaultTheme="<slug>"\` to \`<SlideDeck>\` when the owner asks for a specific theme (or omit it to follow the owner’s default theme).`

const FontPathInput = z.strictObject({
  family: z.string().trim().min(1).max(64),
  path: z.string().trim().min(1).max(600),
  weight: z
    .string()
    .trim()
    .regex(/^(?:[1-9]00(?:\s+[1-9]00)?|normal|bold)$/)
    .optional(),
  style: z.enum(['normal', 'italic']).optional(),
})

const SaveThemeToolInput = z.strictObject({
  slug: CustomThemeSlug.optional().describe('Lowercase URL slug, e.g. "atlas-board". Derived from name if omitted.'),
  name: z.string().trim().min(1).max(60),
  description: z
    .string()
    .trim()
    .max(240)
    .optional()
    .describe('Short guidance on when Sky should pick this theme (e.g. "Executive & investor decks").'),
  scheme: z.enum(['dark', 'light']),
  bg: CssColor.describe('Primary slide canvas background color.'),
  bgGradient: CssGradient.optional().describe(
    'Optional rich CSS radial-gradient or linear-gradient layered over the canvas background.',
  ),
  surface: CssColor.describe('Elevated panel / KPI card fill color.'),
  card: CssColor.optional().describe('Secondary card / control surface color.'),
  border: CssColor.describe('Subtle hairline border color.'),
  fg: CssColor.describe('Primary headline and body ink color (ensure high contrast against bg).'),
  muted: CssColor.describe('Secondary labels, kickers, and chart axis ink color.'),
  accent: CssColor.describe('Primary brand accent (progress bar, active pills, key callouts).'),
  accentSecondary: CssColor.optional().describe(
    'Optional secondary accent paired with accent for gradients/highlights.',
  ),
  ambientGlow: z.boolean().optional().describe('Soft radial brand-tinted ambient wash in the background.'),
  headingFont: FontStack.describe('CSS font-family stack for slide headlines.'),
  bodyFont: FontStack.optional().describe('CSS font-family stack for body copy and controls.'),
  chartColors: z.array(CssColor).min(3).max(5).describe('3 to 5 distinct chart series colors.'),
  positive: CssColor.describe('Positive delta / upward metric color.'),
  negative: CssColor.describe('Negative delta / risk alert color.'),
  logoPath: z
    .string()
    .trim()
    .max(600)
    .optional()
    .describe('Optional local file path to an SVG, PNG, WebP, or JPG logo mark to attach to the theme.'),
  logoPosition: LogoPosition.optional().describe('Corner placement for the logo mark.'),
  logoHeight: z.number().min(14).max(64).optional().describe('Logo display height in px at standard slide scale.'),
  logoOpacity: z.number().min(0.2).max(1).optional().describe('Logo opacity from 0.2 to 1.'),
  logoOnCoverOnly: z.boolean().optional().describe('Show logo only on cover slides when true.'),
  fontPaths: z
    .array(FontPathInput)
    .max(4)
    .optional()
    .describe('Optional local .woff2/.woff/.ttf/.otf font files to bundle into the theme.'),
  footerText: z.string().trim().max(100).optional().describe('Optional subtle footer text on slides.'),
  setAsDefault: z.boolean().optional().describe('Set this theme as the default theme for new Sky Slides decks.'),
})

export interface ThemeAssetRoots {
  notebookDir?: string
  userDataDir?: string
  homeDir?: string
}

async function resolveLocalFile(rawPath: string, roots: ThemeAssetRoots): Promise<string | null> {
  const home = roots.homeDir ?? os.homedir()
  const expanded = rawPath.startsWith('~/') ? path.join(home, rawPath.slice(2)) : rawPath
  const candidates = path.isAbsolute(expanded)
    ? [expanded]
    : [
        ...(roots.notebookDir ? [path.resolve(roots.notebookDir, expanded)] : []),
        ...(roots.userDataDir ? [path.resolve(roots.userDataDir, expanded)] : []),
        path.resolve(home, expanded),
      ]
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null)
    if (info?.isFile()) return candidate
  }
  return null
}

/** Build a live 3-slide `@sky/view` preview deck showcasing a newly created or updated theme. */
export function buildThemePreviewView(theme: SlideThemeRecord): { title: string; code: string; data: string } {
  const safeSlug = JSON.stringify(theme.slug)
  const safeName = JSON.stringify(theme.name)
  const safeDesc = JSON.stringify(theme.description ?? 'Custom Sky Slides theme preview')
  const code = `import { useState } from 'react'
import { BarChart, DecisionList, Slide, SlideDeck, SlideMetrics, TimeSeriesChart } from '@sky/view'

export default function View({ data }) {
  const [checks, setChecks] = useState({ d1: 'keep', d2: 'keep' })
  return (
    <SlideDeck title={${safeName}} defaultTheme={${safeSlug}}>
      <Slide
        layout="cover"
        kicker="Theme Preview"
        badge={${safeName}}
        title="Headline & Brand Atmosphere"
        subtitle={${safeDesc}}
        notes={['Inspect background depth, typography, KPI contrast, and logo placement.']}
      >
        <SlideMetrics items={data.kpis} />
      </Slide>

      <Slide
        layout="chart"
        kicker="01 · Data Visualization"
        title="Chart palette and delta readability"
        subtitle="Primary series, projection line, and positive/negative tones."
        callout="+18.4%"
        calloutTone="positive"
        notes={['Verify chart gridlines, series separation, and callout contrast.']}
      >
        <TimeSeriesChart
          data={data.trend}
          series={[
            { key: 'primary', label: 'Primary Series' },
            { key: 'secondary', label: 'Secondary Series', dashed: true },
          ]}
          format="usd"
          height={250}
        />
      </Slide>

      <Slide
        layout="split"
        kicker="02 · Waterfall & Decisions"
        title="Balanced hierarchy on dense slides"
        subtitle="Check surface elevation, muted copy, and accent badges."
        callout="-$42k"
        calloutTone="negative"
        aside={
          <DecisionList
            items={data.decisions}
            choices={checks}
            onChange={(id, val) => setChecks((prev) => ({ ...prev, [id]: val }))}
            options={[
              { value: 'keep', label: 'Looks great', tone: 'positive' },
              { value: 'tune', label: 'Tweak' },
            ]}
          />
        }
        notes={['Check negative callout contrast and elevated surface borders.']}
      >
        <BarChart data={data.bridge} mode="waterfall" format="usd" height={245} />
      </Slide>
    </SlideDeck>
  )
}
`
  const data = JSON.stringify({
    kpis: [
      { label: 'Net Margin', value: '34.2%', tone: 'positive' },
      { label: 'Active Growth', value: '+18.4%', tone: 'positive' },
      { label: 'Burn Variance', value: '-$42k', tone: 'negative' },
    ],
    trend: [
      { date: '2026-07-01', primary: 820000, secondary: 640000 },
      { date: '2026-08-01', primary: 890000, secondary: 675000 },
      { date: '2026-09-01', primary: 945000, secondary: 710000 },
      { date: '2026-10-01', primary: 1030000, secondary: 745000 },
      { date: '2026-11-01', primary: 1120000, secondary: 790000 },
    ],
    bridge: [
      { label: 'Start', fullLabel: 'Opening balance', value: 820000, kind: 'total' },
      { label: 'Core', fullLabel: 'Core revenue', value: 410000, kind: 'delta' },
      { label: 'Expansion', fullLabel: 'Net expansion', value: 165000, kind: 'delta' },
      { label: 'Infra', fullLabel: 'Cloud & AI spend', value: -145000, kind: 'delta' },
      { label: 'Ops', fullLabel: 'Operating costs', value: -130000, kind: 'delta' },
      { label: 'End', fullLabel: 'Ending balance', value: 1120000, kind: 'total' },
    ],
    decisions: [
      { id: 'd1', title: 'Typography & contrast', subtitle: 'Readable at stage scale' },
      { id: 'd2', title: 'Chart series palette', subtitle: 'Clear separation on dark/light surface' },
    ],
  })
  return { title: `${theme.name} · Theme Preview`, code, data }
}

export function createThemeTools(themes: ThemesStore, roots: ThemeAssetRoots = {}) {
  const list_themes = tool({
    description:
      'List all available Sky Slides themes (built-in and saved custom themes), including which theme is currently set as default.',
    inputSchema: z.strictObject({}),
    execute: async () => {
      const [custom, defaultTheme] = await Promise.all([themes.list(), themes.getDefault()])
      return {
        ok: true as const,
        defaultTheme: defaultTheme ?? 'keynote',
        builtin: BUILTIN_THEMES.map((b) => ({
          slug: b.slug,
          name: b.name,
          scheme: b.scheme,
          description: b.description,
        })),
        custom: custom.map((t) => ({
          slug: t.slug,
          name: t.name,
          scheme: t.scheme,
          description: t.description,
          bg: t.bg,
          bgGradient: t.bgGradient,
          accent: t.accent,
          accentSecondary: t.accentSecondary,
          headingFont: t.headingFont,
          bodyFont: t.bodyFont,
          chartColors: t.chartColors,
          hasLogo: Boolean(t.logo),
          logoPosition: t.logo?.position,
          fonts: t.fonts?.map((f) => `${f.family} (${f.weight} ${f.style})`) ?? [],
          footerText: t.footerText,
          updatedAt: t.updatedAt,
        })),
      }
    },
  })

  const save_theme = tool({
    description:
      'Create or update a reusable custom Sky Slides theme with palette, gradients, typography, chart colors, and optional local logo/font files. Renders a live 3-slide preview inline in Chat.',
    inputSchema: SaveThemeToolInput,
    execute: async (input) => {
      const {
        logoPath,
        logoPosition,
        logoHeight,
        logoOpacity,
        logoOnCoverOnly,
        fontPaths,
        setAsDefault,
        ...themeFields
      } = input
      const warnings: string[] = []
      try {
        let saved = await themes.save(themeFields)

        if (logoPath) {
          const resolvedLogo = await resolveLocalFile(logoPath, roots)
          if (!resolvedLogo) {
            warnings.push(
              `Logo file was not found at "${logoPath}". You can upload it later in Sky Made → Slide Themes.`,
            )
          } else {
            try {
              saved = await themes.setLogoFromPath(saved.slug, resolvedLogo, {
                ...(logoPosition && { position: logoPosition }),
                ...(logoHeight !== undefined && { height: logoHeight }),
                ...(logoOpacity !== undefined && { opacity: logoOpacity }),
                ...(logoOnCoverOnly !== undefined && { onCoverOnly: logoOnCoverOnly }),
              })
            } catch (err) {
              warnings.push(`Could not attach logo: ${err instanceof Error ? err.message : String(err)}`)
            }
          }
        } else if (
          saved.logo &&
          (logoPosition || logoHeight !== undefined || logoOpacity !== undefined || logoOnCoverOnly !== undefined)
        ) {
          const { createdAt: _createdAt, updatedAt: _updatedAt, ...restSaved } = saved
          saved = await themes.save({
            ...restSaved,
            logo: {
              ...saved.logo,
              ...(logoPosition && { position: logoPosition }),
              ...(logoHeight !== undefined && { height: logoHeight }),
              ...(logoOpacity !== undefined && { opacity: logoOpacity }),
              ...(logoOnCoverOnly !== undefined && { onCoverOnly: logoOnCoverOnly }),
            },
          })
        }

        if (fontPaths?.length) {
          for (const fontEntry of fontPaths) {
            const resolvedFont = await resolveLocalFile(fontEntry.path, roots)
            if (!resolvedFont) {
              warnings.push(
                `Font file "${fontEntry.family}" was not found at "${fontEntry.path}". Upload it in Sky Made → Slide Themes.`,
              )
              continue
            }
            try {
              saved = await themes.addFontFromPath(saved.slug, resolvedFont, {
                family: fontEntry.family,
                weight: fontEntry.weight,
                style: fontEntry.style,
              })
            } catch (err) {
              warnings.push(
                `Could not attach font "${fontEntry.family}": ${err instanceof Error ? err.message : String(err)}`,
              )
            }
          }
        }

        if (setAsDefault) {
          await themes.setDefault(saved.slug)
        }

        const previewView = buildThemePreviewView(saved)
        return {
          ok: true as const,
          slug: saved.slug,
          name: saved.name,
          themeHref: `/made/themes/${encodeURIComponent(saved.slug)}`,
          setAsDefault: Boolean(setAsDefault),
          hasLogo: Boolean(saved.logo),
          fontCount: saved.fonts?.length ?? 0,
          ...(warnings.length > 0 && { warnings }),
          view: previewView,
        }
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : 'Could not save theme.',
        }
      }
    },
  })

  return { list_themes, save_theme }
}
