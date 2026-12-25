/**
 * Fallbacks for slide design choices left open by the mission and the target deck.
 */

export interface RgbColor {
  red: number
  green: number
  blue: number
}

/** #RRGGBB → Slides API rgbColor floats (3-decimal precision). */
export function hexToRgb01(hex: string): RgbColor {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!match) throw new Error(`Not a #RRGGBB color: ${hex}`)
  const value = Number.parseInt(match[1], 16)
  const to01 = (byte: number) => Math.round((byte / 255) * 1000) / 1000
  return { red: to01((value >> 16) & 0xff), green: to01((value >> 8) & 0xff), blue: to01(value & 0xff) }
}

export const EMU_PER_PT = 12700

export type SlideTheme = 'light' | 'dark' | 'warm'

type ColorRole = 'text' | 'mutedText' | 'accent' | 'background' | 'surface'

/** Per-theme color roles; fonts, sizes and geometry are theme-invariant. */
export const SLIDE_THEMES: Record<SlideTheme, Record<ColorRole, string>> = {
  light: {
    text: '#1B1F2A',
    mutedText: '#5C6470',
    accent: '#2557D6',
    background: '#FFFFFF',
    surface: '#F2F5FA',
  },
  dark: {
    text: '#F4F6FA',
    mutedText: '#9AA3B2',
    accent: '#6FA8FF',
    background: '#14161C',
    surface: '#1E222B',
  },
  warm: {
    text: '#2A211B',
    mutedText: '#75685C',
    accent: '#C25E2E',
    background: '#FAF6F0',
    surface: '#F1E9DE',
  },
}

export const SLIDE_DESIGN = {
  // Default 16:9 page
  page: { widthEmu: 9144000, heightEmu: 5143500 },
  marginPt: 48,
  fonts: { heading: 'Montserrat', body: 'Open Sans' },
  sizesPt: {
    deckTitle: 40,
    sectionTitle: 32,
    slideTitle: 26,
    body: 16,
    caption: 12,
    bigNumber: 72,
  },
} as const

/**
 * Include API-ready rgbColor floats and EMU geometry for the default page.
 */
export function slideDesignPromptSection(): string {
  const d = SLIDE_DESIGN
  const marginEmu = d.marginPt * EMU_PER_PT
  const contentWidthEmu = d.page.widthEmu - 2 * marginEmu
  const contentHeightEmu = d.page.heightEmu - 2 * marginEmu
  const paletteLines = (theme: SlideTheme) =>
    (Object.entries(SLIDE_THEMES[theme]) as Array<[ColorRole, string]>).map(
      ([role, hex]) => `- ${role} ${hex} → \`${JSON.stringify(hexToRgb01(hex))}\``,
    )
  return [
    '# Slide design defaults',
    '',
    'Use these fallbacks only for choices left open by the mission, target deck, template and brand. Preserve existing placeholder styling when filling a template.',
    '',
    '## Palette',
    '',
    'Choose consistent roles for text, muted text, accent, background and surface before composing. Derive additional series colors from the target identity when needed.',
    '',
    '- Use exact brand values where supplied. Convert hex channels to rgbColor floats by dividing by 255.',
    '- Without an established identity, use the requested look or a suitable palette below. Default to light.',
    '',
    '### light (default)',
    ...paletteLines('light'),
    '',
    '### dark',
    ...paletteLines('dark'),
    '',
    '### warm',
    ...paletteLines('warm'),
    '',
    'Give every newly composed slide a background. Check foreground contrast against the actual background.',
    '',
    '## Fallback typography',
    `- Headings: ${d.fonts.heading} — deck title ${d.sizesPt.deckTitle}pt, section title ${d.sizesPt.sectionTitle}pt, slide title ${d.sizesPt.slideTitle}pt, all color text`,
    `- Body: ${d.fonts.body} ${d.sizesPt.body}pt color text; captions ${d.sizesPt.caption}pt color mutedText; big numbers ${d.fonts.heading} ${d.sizesPt.bigNumber}pt color accent`,
    '',
    '## Default page geometry (EMU, 1pt = 12700 EMU)',
    `- Page: ${d.page.widthEmu} x ${d.page.heightEmu}`,
    `- Margin: ${d.marginPt}pt = ${marginEmu} EMU on every side`,
    `- Content box: translate {${marginEmu}, ${marginEmu}}, size ${contentWidthEmu} x ${contentHeightEmu}`,
    `- Slide title box: translate {${marginEmu}, ${marginEmu}}, size ${contentWidthEmu} x ${Math.round(d.sizesPt.slideTitle * 1.6 * EMU_PER_PT)}`,
    '',
    'If content overflows, edit it down, use notes or split the slide within the brief. Keep text readable.',
  ].join('\n')
}
