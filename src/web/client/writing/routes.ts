export const WRITING_STYLE_BASE = '/settings/me/writing-style'

export type WritingStyleView = 'guide' | 'learning' | 'try' | 'history'

export const WRITING_STYLE_VIEWS: readonly {
  id: WritingStyleView
  label: string
  href: string
  title: string
}[] = [
  { id: 'guide', label: 'Style Guide', href: WRITING_STYLE_BASE, title: 'Writing Style' },
  {
    id: 'learning',
    label: 'Learning',
    href: `${WRITING_STYLE_BASE}/learning`,
    title: 'Writing Style · Learning',
  },
  { id: 'try', label: 'Try It', href: `${WRITING_STYLE_BASE}/try`, title: 'Writing Style · Try It' },
  {
    id: 'history',
    label: 'History',
    href: `${WRITING_STYLE_BASE}/history`,
    title: 'Writing Style · History',
  },
] as const

export function writingStyleHref(view: WritingStyleView): string {
  return WRITING_STYLE_VIEWS.find((entry) => entry.id === view)?.href ?? WRITING_STYLE_BASE
}

/** Parse any Writing Style settings path safely without throwing on malformed URI encoding. */
export function writingStyleRoute(path: string): {
  view: WritingStyleView
  title: string
  canonical?: string
} {
  const clean = path.replace(/\/+$/, '') || '/'
  if (clean === '/settings/writing-voice') {
    return { view: 'guide', title: 'Writing Style', canonical: WRITING_STYLE_BASE }
  }
  if (clean === WRITING_STYLE_BASE) {
    return { view: 'guide', title: 'Writing Style' }
  }
  if (clean.startsWith(`${WRITING_STYLE_BASE}/`)) {
    const rest = clean.slice(WRITING_STYLE_BASE.length + 1)
    if (rest === 'learning') return { view: 'learning', title: 'Writing Style · Learning' }
    if (rest === 'try') return { view: 'try', title: 'Writing Style · Try It' }
    if (rest === 'history') return { view: 'history', title: 'Writing Style · History' }
    return { view: 'guide', title: 'Writing Style', canonical: WRITING_STYLE_BASE }
  }
  return { view: 'guide', title: 'Writing Style' }
}
