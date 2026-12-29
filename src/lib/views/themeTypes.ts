import { z } from 'zod'

export const BUILTIN_THEME_SLUGS = ['keynote', 'editorial', 'sky'] as const
export type BuiltinThemeSlug = (typeof BUILTIN_THEME_SLUGS)[number]

export const RESERVED_CUSTOM_SLUGS = new Set<string>([
  ...BUILTIN_THEME_SLUGS,
  '_api',
  'new',
  'default',
  'logo',
  'fonts',
])

export const ThemeSlug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use lowercase letters, numbers, and hyphens (1-64 chars).')

export const CustomThemeSlug = ThemeSlug.refine(
  (slug) => !RESERVED_CUSTOM_SLUGS.has(slug),
  'Reserved theme slug. Choose a custom name.',
)

const UNSAFE_CSS = /[;{}<>\\]|url\s*\(|@import|expression\s*\(/i

export const CssColor = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .refine(
    (v) =>
      !UNSAFE_CSS.test(v) &&
      (/^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/.test(v) ||
        /^(?:rgb|rgba|hsl|hsla|oklch)\(\s*[0-9.,%\s/+-]+\s*\)$/i.test(v)),
    'Use a valid hex, rgb/rgba, hsl/hsla, or oklch color.',
  )

export const CssGradient = z
  .string()
  .trim()
  .min(10)
  .max(500)
  .refine(
    (v) => !UNSAFE_CSS.test(v) && /^(?:linear|radial|conic)-gradient\([\s\S]+\)$/i.test(v),
    'Use a valid CSS linear-gradient, radial-gradient, or conic-gradient value.',
  )

export const FontStack = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine(
    (v) => !UNSAFE_CSS.test(v) && /^[a-zA-Z0-9\s,'"-]+$/.test(v),
    'Use a standard CSS font-family stack (letters, numbers, spaces, quotes, hyphens, commas).',
  )

export const LogoPosition = z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right'])
export type LogoPosition = z.infer<typeof LogoPosition>

export const AssetFilename = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/, 'Invalid asset filename.')
  .refine((name) => !name.includes('..'), 'Invalid asset filename.')

export const ThemeLogoAsset = z.strictObject({
  filename: AssetFilename,
  mime: z.enum(['image/svg+xml', 'image/png', 'image/webp', 'image/jpeg']),
  position: LogoPosition.default('top-right'),
  height: z.number().min(14).max(64).default(24),
  opacity: z.number().min(0.2).max(1).default(0.92),
  onCoverOnly: z.boolean().optional(),
})
export type ThemeLogoAsset = z.infer<typeof ThemeLogoAsset>

export const ThemeFontAsset = z.strictObject({
  family: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((v) => !UNSAFE_CSS.test(v) && /^[a-zA-Z0-9\s-]+$/.test(v), 'Invalid font family name.'),
  filename: AssetFilename,
  mime: z.enum(['font/woff2', 'font/woff', 'font/ttf', 'font/otf']),
  weight: z
    .string()
    .trim()
    .regex(/^(?:[1-9]00(?:\s+[1-9]00)?|normal|bold)$/)
    .default('400'),
  style: z.enum(['normal', 'italic']).default('normal'),
})
export type ThemeFontAsset = z.infer<typeof ThemeFontAsset>

export const SlideThemeInput = z.strictObject({
  slug: CustomThemeSlug.optional(),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240).optional(),
  scheme: z.enum(['dark', 'light']),
  bg: CssColor,
  bgGradient: CssGradient.optional(),
  surface: CssColor,
  card: CssColor.optional(),
  border: CssColor,
  fg: CssColor,
  muted: CssColor,
  accent: CssColor,
  accentSecondary: CssColor.optional(),
  ambientGlow: z.boolean().optional(),
  headingFont: FontStack,
  bodyFont: FontStack.optional(),
  chartColors: z.array(CssColor).min(3).max(5),
  positive: CssColor,
  negative: CssColor,
  logo: ThemeLogoAsset.optional(),
  fonts: z.array(ThemeFontAsset).max(4).optional(),
  footerText: z.string().trim().max(100).optional(),
})
export type SlideThemeInput = z.infer<typeof SlideThemeInput>

export const SlideThemeRecord = SlideThemeInput.extend({
  slug: CustomThemeSlug,
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
})
export type SlideThemeRecord = z.infer<typeof SlideThemeRecord>

export interface ResolvedFontFace {
  family: string
  weight: string
  style: 'normal' | 'italic'
  format: 'woff2' | 'woff' | 'truetype' | 'opentype'
  dataUri: string
}

export interface ResolvedSlideTheme extends SlideThemeRecord {
  logoDataUri?: string
  fontFaces?: ResolvedFontFace[]
}

export interface BuiltinThemeMeta {
  slug: BuiltinThemeSlug
  name: string
  shortLabel: string
  description: string
  scheme: 'dark' | 'light'
  bg: string
  surface: string
  fg: string
  muted: string
  accent: string
  accentSecondary?: string
  headingFont: string
  chartColors: string[]
}

export const BUILTIN_THEMES: readonly BuiltinThemeMeta[] = [
  {
    slug: 'keynote',
    name: 'Keynote Dark',
    shortLabel: 'Dark',
    description: 'Deep charcoal stage with soft luminous glow and crisp sans typography.',
    scheme: 'dark',
    bg: '#111319',
    surface: 'rgba(255, 255, 255, 0.06)',
    fg: '#f5f7fb',
    muted: '#9aa4b5',
    accent: '#7db4f0',
    accentSecondary: '#59c6ad',
    headingFont: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    chartColors: ['#7db4f0', '#59c6ad', '#b69af4', '#eda569', '#ec8e96'],
  },
  {
    slug: 'editorial',
    name: 'Editorial Paper',
    shortLabel: 'Paper',
    description: 'Warm ivory paper canvas with serif headlines and restrained ink.',
    scheme: 'light',
    bg: '#faf7f2',
    surface: '#f2ece2',
    fg: '#1f1b16',
    muted: '#6f6659',
    accent: '#2b547e',
    accentSecondary: '#1f7a68',
    headingFont: "'Iowan Old Style', Georgia, Cambria, 'Times New Roman', serif",
    chartColors: ['#2b547e', '#1f7a68', '#6c4ab6', '#c6722d', '#c44e52'],
  },
  {
    slug: 'sky',
    name: 'Sky',
    shortLabel: 'Sky',
    description: 'Clean neutral canvas matching Sky’s native light and dark appearance.',
    scheme: 'light',
    bg: '#ffffff',
    surface: '#f5f6f8',
    fg: '#181a1f',
    muted: '#6b7280',
    accent: '#2b547e',
    accentSecondary: '#1f7a68',
    headingFont: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    chartColors: ['#2b547e', '#1f7a68', '#6c4ab6', '#c6722d', '#c44e52'],
  },
]
