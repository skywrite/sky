import { Button } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type { LogoPosition, ResolvedSlideTheme } from '#lib/views/themeTypes.ts'
import { notifySlideThemesChanged, refreshSlideThemes, useSlideThemes } from '../../views/slideThemes.ts'
import { MadeFrame, type MadeFrameProps } from '../MadeFrame.tsx'
import type { Say } from '../useNotice.ts'
import { themeHref, THEMES_PAGE } from './routes.ts'
import { ThemeCard, type ThemeItem } from './ThemeCard.tsx'
import { ThemeDetails } from './ThemeDetails.tsx'
import './ThemesPage.css'

async function readApiError(res: Response, fallback: string): Promise<string> {
  const json = (await res.json().catch(() => null)) as { message?: string } | null
  return json?.message || fallback
}

function buildPageFontsCss(themes: readonly ResolvedSlideTheme[]): string {
  const rules: string[] = []
  for (const theme of themes) {
    for (const face of theme.fontFaces ?? []) {
      const family = face.family.replace(/['\\]/g, '')
      rules.push(
        `@font-face{font-family:'${family}';src:url(${face.dataUri}) format('${face.format}');font-weight:${face.weight};font-style:${face.style};font-display:swap;}`,
      )
    }
  }
  return rules.join('\n')
}

export function ThemesPage({
  askedSlug,
  wide,
  navigate,
  onMade,
  onChat,
  onAsk,
  say,
  frame,
}: {
  askedSlug: string | null
  wide: boolean
  navigate: (to: string, replace?: boolean) => void
  onMade: () => void
  onChat: () => void
  onAsk: (ask: string) => void
  say: Say
  frame: Pick<MadeFrameProps, 'rail' | 'adding' | 'notice' | 'onClose'>
}) {
  const snapshot = useSlideThemes()
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    void refreshSlideThemes()
  }, [])

  // Inject custom @font-face rules on this management page so ThemeCards & ThemeDetails preview custom fonts live.
  useEffect(() => {
    const css = buildPageFontsCss(snapshot.themes)
    const id = 'sky-made-theme-fonts'
    let el = document.getElementById(id) as HTMLStyleElement | null
    if (!css) {
      el?.remove()
      return
    }
    if (!el) {
      el = document.createElement('style')
      el.id = id
      document.head.appendChild(el)
    }
    el.textContent = css
    return () => {
      document.getElementById(id)?.remove()
    }
  }, [snapshot.themes])

  const customItems: ThemeItem[] = useMemo(
    () => snapshot.themes.map((theme) => ({ kind: 'custom', theme })),
    [snapshot.themes],
  )
  const builtinItems: ThemeItem[] = useMemo(
    () => snapshot.builtin.map((theme) => ({ kind: 'builtin', theme })),
    [snapshot.builtin],
  )
  const allItems = useMemo(() => [...customItems, ...builtinItems], [customItems, builtinItems])

  const askedItem = askedSlug ? allItems.find((entry) => entry.theme.slug === askedSlug) : undefined
  const selected = askedItem ?? (wide ? allItems[0] : undefined)
  const activeDefault = snapshot.defaultTheme ?? 'keynote'

  useEffect(() => {
    document.title = askedItem ? `sky · Slide Themes · ${askedItem.theme.name}` : 'sky · Slide Themes'
  }, [askedItem?.theme.name])

  const { show } = frame.rail
  useEffect(() => {
    if (askedSlug) show()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedSlug])

  const createBlankTheme = async () => {
    if (creating) return
    setCreating(true)
    try {
      const existingNames = new Set(snapshot.themes.map((t) => t.name.toLowerCase()))
      let n = snapshot.themes.length + 1
      let name = `Custom Theme ${n}`
      while (existingNames.has(name.toLowerCase())) {
        n++
        name = `Custom Theme ${n}`
      }
      const res = await fetch('/apps/_api/themes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          description: 'Custom Sky Slides theme.',
          scheme: 'dark',
          bg: '#101322',
          bgGradient: 'radial-gradient(circle at 80% 18%, #22264a 0%, #101322 72%)',
          surface: 'rgba(255, 255, 255, 0.06)',
          border: 'rgba(255, 255, 255, 0.14)',
          fg: '#f5f7ff',
          muted: '#9ca4c0',
          accent: '#7c5cff',
          accentSecondary: '#38bdf8',
          ambientGlow: true,
          headingFont: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
          chartColors: ['#7c5cff', '#38bdf8', '#34d399', '#fbbf24', '#f472b6'],
          positive: '#34d399',
          negative: '#f87171',
        }),
      })
      if (!res.ok) throw new Error(await readApiError(res, 'Could not create theme.'))
      const json = (await res.json()) as { theme?: { slug: string; name: string } }
      await refreshSlideThemes()
      if (json.theme?.slug) navigate(themeHref(json.theme.slug), true)
      say(`Created “${json.theme?.name ?? name}”`, { tone: 'kept' })
    } catch (err) {
      say(err instanceof Error ? err.message : 'Could not create theme.', { tone: 'failed' })
    } finally {
      setCreating(false)
    }
  }

  const handleDuplicate = async (item: ThemeItem) => {
    const baseName = `${item.theme.name} Copy`
    let name = baseName
    let suffix = 2
    const existing = new Set(snapshot.themes.map((t) => t.name.toLowerCase()))
    while (existing.has(name.toLowerCase())) {
      name = `${baseName} ${suffix++}`
    }
    const body =
      item.kind === 'custom'
        ? {
            name,
            ...(item.theme.description && { description: item.theme.description }),
            scheme: item.theme.scheme,
            bg: item.theme.bg,
            ...(item.theme.bgGradient && { bgGradient: item.theme.bgGradient }),
            surface: item.theme.surface,
            border: item.theme.border,
            fg: item.theme.fg,
            muted: item.theme.muted,
            accent: item.theme.accent,
            ...(item.theme.accentSecondary && { accentSecondary: item.theme.accentSecondary }),
            ambientGlow: item.theme.ambientGlow,
            headingFont: item.theme.headingFont,
            ...(item.theme.bodyFont && { bodyFont: item.theme.bodyFont }),
            chartColors: item.theme.chartColors,
            positive: item.theme.positive,
            negative: item.theme.negative,
            ...(item.theme.footerText && { footerText: item.theme.footerText }),
          }
        : {
            name,
            description: item.theme.description,
            scheme: item.theme.scheme,
            bg: item.theme.bg,
            surface: item.theme.surface,
            border: item.theme.scheme === 'dark' ? 'rgba(255, 255, 255, 0.14)' : '#e4dbcd',
            fg: item.theme.fg,
            muted: item.theme.muted,
            accent: item.theme.accent,
            ...(item.theme.accentSecondary && { accentSecondary: item.theme.accentSecondary }),
            ambientGlow: item.theme.slug === 'keynote',
            headingFont: item.theme.headingFont,
            chartColors: item.theme.chartColors,
            positive: item.theme.scheme === 'dark' ? '#4ad295' : '#1d7f59',
            negative: item.theme.scheme === 'dark' ? '#f07b7e' : '#c44545',
          }
    const res = await fetch('/apps/_api/themes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      say(await readApiError(res, 'Could not duplicate theme.'), { tone: 'failed' })
      return
    }
    const json = (await res.json()) as { theme?: { slug: string; name: string } }
    await refreshSlideThemes()
    if (json.theme?.slug) navigate(themeHref(json.theme.slug), true)
    say(`Created “${json.theme?.name ?? name}”`, { tone: 'kept' })
  }

  const handleSetDefault = async (slug: string) => {
    const res = await fetch('/apps/_api/themes/default', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug }),
    })
    if (!res.ok) {
      say(await readApiError(res, 'Could not update default theme.'), { tone: 'failed' })
      return
    }
    await refreshSlideThemes()
    const target = allItems.find((i) => i.theme.slug === slug)
    say(`Default slide theme set to “${target?.theme.name ?? slug}”`, { tone: 'kept' })
  }

  const handleSave = async (_slug: string, payload: Record<string, unknown>) => {
    const res = await fetch('/apps/_api/themes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) throw new Error(await readApiError(res, 'Could not save theme.'))
    await refreshSlideThemes()
    notifySlideThemesChanged()
    say('Saved theme changes', { tone: 'kept' })
  }

  const handleUploadLogo = async (
    slug: string,
    file: File,
    opts: { position: LogoPosition; height: number; opacity: number; onCoverOnly: boolean },
  ) => {
    const form = new FormData()
    form.append('file', file)
    form.append('position', opts.position)
    form.append('height', String(opts.height))
    form.append('opacity', String(opts.opacity))
    form.append('onCoverOnly', String(opts.onCoverOnly))
    const res = await fetch(`/apps/_api/themes/${encodeURIComponent(slug)}/logo`, { method: 'POST', body: form })
    if (!res.ok) throw new Error(await readApiError(res, 'Could not upload logo.'))
    await refreshSlideThemes()
    say('Updated theme logo', { tone: 'kept' })
  }

  const handleRemoveLogo = async (slug: string) => {
    const res = await fetch(`/apps/_api/themes/${encodeURIComponent(slug)}/logo`, { method: 'DELETE' })
    if (!res.ok) {
      say(await readApiError(res, 'Could not remove logo.'), { tone: 'failed' })
      return
    }
    await refreshSlideThemes()
    say('Moved theme logo to Trash', { tone: 'removed' })
  }

  const handleUploadFont = async (
    slug: string,
    file: File,
    meta: { family: string; weight: string; style: 'normal' | 'italic' },
  ) => {
    const form = new FormData()
    form.append('file', file)
    form.append('family', meta.family)
    form.append('weight', meta.weight)
    form.append('style', meta.style)
    const res = await fetch(`/apps/_api/themes/${encodeURIComponent(slug)}/fonts`, { method: 'POST', body: form })
    if (!res.ok) throw new Error(await readApiError(res, 'Could not upload font.'))
    await refreshSlideThemes()
    say(`Added font “${meta.family}”`, { tone: 'kept' })
  }

  const handleRemoveFont = async (slug: string, filename: string) => {
    const res = await fetch(`/apps/_api/themes/${encodeURIComponent(slug)}/fonts/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    })
    if (!res.ok) {
      say(await readApiError(res, 'Could not remove font.'), { tone: 'failed' })
      return
    }
    await refreshSlideThemes()
    say('Moved font file to Trash', { tone: 'removed' })
  }

  const handleDelete = async (slug: string, name: string) => {
    const res = await fetch(`/apps/_api/themes/${encodeURIComponent(slug)}`, { method: 'DELETE' })
    if (!res.ok) {
      say(await readApiError(res, 'Could not move theme to Trash.'), { tone: 'failed' })
      return
    }
    if (askedSlug === slug) navigate(THEMES_PAGE, true)
    await refreshSlideThemes()
    say(`Moved “${name}” to Trash`, { tone: 'removed' })
  }

  return (
    <MadeFrame
      {...frame}
      crumbs={[
        { label: 'Chat', far: true, onClick: onChat },
        { label: 'Sky Made', onClick: onMade },
      ]}
      name="Slide Themes"
      dropWords="Drop to keep it in Reference Files"
      action={
        <div className="sky-themes-head-acts">
          <Button
            className="sky-themes-new-btn"
            size="xs"
            variant="secondary"
            loading={creating}
            onClick={() => void createBlankTheme()}
          >
            New theme
          </Button>
          <Button
            size="xs"
            variant="primary"
            onClick={() =>
              onAsk(
                'Create a custom Sky Slides theme based on our brand colors, typography, and logo. Show me a live preview so we can refine it.',
              )
            }
          >
            Create with Sky
          </Button>
        </div>
      }
      side={
        selected && (
          <ThemeDetails
            item={selected}
            isDefault={selected.theme.slug === activeDefault}
            onSetDefault={handleSetDefault}
            onSave={handleSave}
            onDuplicate={handleDuplicate}
            onAsk={onAsk}
            onUploadLogo={handleUploadLogo}
            onRemoveLogo={handleRemoveLogo}
            onUploadFont={handleUploadFont}
            onRemoveFont={handleRemoveFont}
            onDelete={handleDelete}
          />
        )
      }
      asked={Boolean(askedItem)}
    >
      <div className="sky-col sky-made-col sky-themes-col">
        <section className="sky-themes-section" aria-label="Custom Themes">
          <h2 className="sky-made-day">
            Custom Themes
            {customItems.length > 0 && <span className="sky-count">{customItems.length}</span>}
          </h2>
          {customItems.length > 0 ? (
            <div className="sky-themes-grid">
              {customItems.map((entry) => (
                <ThemeCard
                  key={entry.theme.slug}
                  item={entry}
                  picked={selected?.theme.slug === entry.theme.slug}
                  isDefault={entry.theme.slug === activeDefault}
                  navigate={navigate}
                />
              ))}
            </div>
          ) : (
            <div className="sky-themes-empty">
              <p>
                Ask Sky in Chat to create a brand theme from an existing deck, screenshot, or brand guide — or start a
                custom theme here and upload your own logo and fonts.
              </p>
              <div className="sky-themes-empty-acts">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    onAsk(
                      'Create a custom Sky Slides theme based on our brand colors, typography, and logo. Show me a live preview so we can refine it.',
                    )
                  }
                >
                  Create with Sky
                </Button>
                <Button size="sm" variant="secondary" loading={creating} onClick={() => void createBlankTheme()}>
                  New blank theme
                </Button>
              </div>
            </div>
          )}
        </section>

        <section className="sky-themes-section" aria-label="Built-in Themes">
          <h2 className="sky-made-day">
            Built-in Themes
            <span className="sky-count">{builtinItems.length}</span>
          </h2>
          <div className="sky-themes-grid">
            {builtinItems.map((entry) => (
              <ThemeCard
                key={entry.theme.slug}
                item={entry}
                picked={selected?.theme.slug === entry.theme.slug}
                isDefault={entry.theme.slug === activeDefault}
                navigate={navigate}
              />
            ))}
          </div>
        </section>
      </div>
    </MadeFrame>
  )
}
