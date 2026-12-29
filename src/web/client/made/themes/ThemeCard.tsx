import type { CSSProperties } from 'react'
import type { BuiltinThemeMeta, ResolvedSlideTheme } from '#lib/views/themeTypes.ts'
import { inPlace } from '../../shell/inPlace.ts'
import { themeHref } from './routes.ts'
import './ThemeCard.css'

export type ThemeItem = { kind: 'custom'; theme: ResolvedSlideTheme } | { kind: 'builtin'; theme: BuiltinThemeMeta }

export function ThemeMiniPreview({
  theme,
  logoDataUri,
  logoPosition = 'top-right',
  footerText,
}: {
  theme: {
    name: string
    bg: string
    bgGradient?: string
    surface: string
    border?: string
    fg: string
    muted: string
    accent: string
    accentSecondary?: string
    ambientGlow?: boolean
    headingFont: string
    bodyFont?: string
    chartColors: string[]
  }
  logoDataUri?: string
  logoPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  footerText?: string
}) {
  const style = {
    '--t-bg': theme.bg,
    '--t-bg-image': theme.bgGradient ?? 'none',
    '--t-surface': theme.surface,
    '--t-border': theme.border ?? 'rgba(128, 128, 128, 0.2)',
    '--t-fg': theme.fg,
    '--t-muted': theme.muted,
    '--t-accent': theme.accent,
    '--t-accent-2': theme.accentSecondary ?? theme.accent,
    '--t-head-font': theme.headingFont,
    '--t-body-font': theme.bodyFont ?? 'inherit',
  } as CSSProperties

  return (
    <div className="sky-theme-stage" style={style}>
      {theme.ambientGlow !== false && <div className="sky-theme-stage-glow" aria-hidden="true" />}
      <div className="sky-theme-stage-top">
        <span className="sky-theme-stage-kicker">
          {logoDataUri && logoPosition === 'top-left' && (
            <img className="sky-theme-stage-logo" src={logoDataUri} alt="" />
          )}
          <span>01 · OVERVIEW</span>
        </span>
        <span className="sky-theme-stage-right">
          {logoDataUri && logoPosition === 'top-right' && (
            <img className="sky-theme-stage-logo" src={logoDataUri} alt="" />
          )}
          <span className="sky-theme-stage-idx">01 / 05</span>
        </span>
      </div>

      <div className="sky-theme-stage-mid">
        <div className="sky-theme-stage-headline">{theme.name}</div>
        <div className="sky-theme-stage-bars" aria-hidden="true">
          {theme.chartColors.slice(0, 5).map((color, i) => (
            <span
              key={`${color}-${i}`}
              className="sky-theme-stage-bar"
              style={{ background: color, height: `${[54, 82, 66, 94, 72][i]}%` }}
            />
          ))}
        </div>
      </div>

      <div className="sky-theme-stage-foot">
        <span className="sky-theme-stage-footer-left">
          {logoDataUri && logoPosition === 'bottom-left' && (
            <img className="sky-theme-stage-logo" src={logoDataUri} alt="" />
          )}
          {footerText && <span className="sky-theme-stage-footer-text">{footerText}</span>}
        </span>
        {logoDataUri && logoPosition === 'bottom-right' && (
          <img className="sky-theme-stage-logo" src={logoDataUri} alt="" />
        )}
      </div>
      <div className="sky-theme-stage-progress" aria-hidden="true" />
    </div>
  )
}

export function ThemeCard({
  item,
  picked,
  isDefault,
  navigate,
}: {
  item: ThemeItem
  picked: boolean
  isDefault: boolean
  navigate: (to: string, replace?: boolean) => void
}) {
  const { theme } = item
  const href = themeHref(theme.slug)
  const logoDataUri = item.kind === 'custom' ? item.theme.logoDataUri : undefined
  const logoPosition = item.kind === 'custom' ? item.theme.logo?.position : undefined
  const footerText = item.kind === 'custom' ? item.theme.footerText : undefined
  const border = item.kind === 'custom' ? item.theme.border : undefined
  const bgGradient = item.kind === 'custom' ? item.theme.bgGradient : undefined
  const ambientGlow = item.kind === 'custom' ? item.theme.ambientGlow : theme.slug === 'keynote'

  return (
    <a
      href={href}
      className="sky-theme-card"
      data-picked={picked || undefined}
      aria-current={picked ? 'page' : undefined}
      onClick={(event) => inPlace(event, () => navigate(href, true))}
    >
      <ThemeMiniPreview
        theme={{ ...theme, border, bgGradient, ambientGlow }}
        logoDataUri={logoDataUri}
        logoPosition={logoPosition}
        footerText={footerText}
      />
      <div className="sky-theme-card-meta">
        <div className="sky-theme-card-title-row">
          <span className="sky-theme-card-name">{theme.name}</span>
          {isDefault && <span className="sky-theme-card-badge">Default</span>}
        </div>
        <div className="sky-theme-card-swatches" aria-hidden="true">
          {[theme.bg, theme.accent, ...theme.chartColors.slice(0, 4)].map((color, idx) => (
            <span key={`${color}-${idx}`} className="sky-theme-swatch-dot" style={{ background: color }} />
          ))}
        </div>
      </div>
    </a>
  )
}
