import { Button, SegmentedControl, Select, Slider, Switch, TextInput } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { LogoPosition, ResolvedSlideTheme } from '#lib/views/themeTypes.ts'
import { type ThemeItem, ThemeMiniPreview } from './ThemeCard.tsx'
import './ThemeDetails.css'

interface DraftState {
  name: string
  description: string
  scheme: 'dark' | 'light'
  bg: string
  bgGradient: string
  surface: string
  border: string
  fg: string
  muted: string
  accent: string
  accentSecondary: string
  ambientGlow: boolean
  headingFont: string
  bodyFont: string
  chartColors: string[]
  positive: string
  negative: string
  footerText: string
  logoPosition: LogoPosition
  logoHeight: number
  logoOpacity: number
  logoOnCoverOnly: boolean
}

function draftOf(theme: ResolvedSlideTheme): DraftState {
  const paddedCharts = [0, 1, 2, 3, 4].map(
    (i) => theme.chartColors[i] ?? theme.chartColors[i % theme.chartColors.length]!,
  )
  return {
    name: theme.name,
    description: theme.description ?? '',
    scheme: theme.scheme,
    bg: theme.bg,
    bgGradient: theme.bgGradient ?? '',
    surface: theme.surface,
    border: theme.border,
    fg: theme.fg,
    muted: theme.muted,
    accent: theme.accent,
    accentSecondary: theme.accentSecondary ?? '',
    ambientGlow: theme.ambientGlow !== false,
    headingFont: theme.headingFont,
    bodyFont: theme.bodyFont ?? '',
    chartColors: paddedCharts,
    positive: theme.positive,
    negative: theme.negative,
    footerText: theme.footerText ?? '',
    logoPosition: theme.logo?.position ?? 'top-right',
    logoHeight: theme.logo?.height ?? 24,
    logoOpacity: theme.logo?.opacity ?? 0.92,
    logoOnCoverOnly: Boolean(theme.logo?.onCoverOnly),
  }
}

function toHexPickerValue(value: string, fallback = '#7c5cff'): string {
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
  }
  return fallback
}

function ColorField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string
  value: string
  onChange: (next: string) => void
  placeholder?: string
}) {
  return (
    <label className="sky-theme-color-field">
      <span className="sky-theme-field-label">{label}</span>
      <span className="sky-theme-color-input-wrap">
        <input
          type="color"
          className="sky-theme-color-swatch"
          aria-label={`${label} color picker`}
          value={toHexPickerValue(value)}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
        <input
          type="text"
          className="sky-theme-color-text"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </span>
    </label>
  )
}

export function ThemeDetails({
  item,
  isDefault,
  onSetDefault,
  onSave,
  onDuplicate,
  onAsk,
  onUploadLogo,
  onRemoveLogo,
  onUploadFont,
  onRemoveFont,
  onDelete,
}: {
  item: ThemeItem
  isDefault: boolean
  onSetDefault: (slug: string) => Promise<void>
  onSave: (slug: string, payload: Record<string, unknown>) => Promise<void>
  onDuplicate: (item: ThemeItem) => Promise<void>
  onAsk: (prompt: string) => void
  onUploadLogo: (
    slug: string,
    file: File,
    opts: { position: LogoPosition; height: number; opacity: number; onCoverOnly: boolean },
  ) => Promise<void>
  onRemoveLogo: (slug: string) => Promise<void>
  onUploadFont: (
    slug: string,
    file: File,
    meta: { family: string; weight: string; style: 'normal' | 'italic' },
  ) => Promise<void>
  onRemoveFont: (slug: string, filename: string) => Promise<void>
  onDelete: (slug: string, name: string) => Promise<void>
}) {
  const isCustom = item.kind === 'custom'
  const [draft, setDraft] = useState<DraftState | null>(() => (item.kind === 'custom' ? draftOf(item.theme) : null))
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyAsset, setBusyAsset] = useState(false)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [error, setError] = useState('')
  const [fontFamily, setFontFamily] = useState('')
  const [fontWeight, setFontWeight] = useState('700')
  const [fontStyle, setFontStyle] = useState<'normal' | 'italic'>('normal')
  const logoInputRef = useRef<HTMLInputElement>(null)
  const fontInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setDraft(item.kind === 'custom' ? draftOf(item.theme) : null)
    setDirty(false)
    setConfirmTrash(false)
    setError('')
  }, [item.kind === 'custom' ? `${item.theme.slug}:${item.theme.updatedAt}` : item.theme.slug])

  const patch = <K extends keyof DraftState>(key: K, value: DraftState[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
    setDirty(true)
    setError('')
  }

  const previewTheme =
    isCustom && draft
      ? {
          name: draft.name || item.theme.name,
          bg: draft.bg,
          bgGradient: draft.bgGradient.trim() || undefined,
          surface: draft.surface,
          border: draft.border,
          fg: draft.fg,
          muted: draft.muted,
          accent: draft.accent,
          accentSecondary: draft.accentSecondary.trim() || undefined,
          ambientGlow: draft.ambientGlow,
          headingFont: draft.headingFont,
          bodyFont: draft.bodyFont.trim() || undefined,
          chartColors: draft.chartColors,
        }
      : {
          ...item.theme,
          ambientGlow: item.theme.slug === 'keynote',
        }

  const handleSave = async () => {
    if (!isCustom || !draft || saving) return
    setSaving(true)
    setError('')
    try {
      const logo = item.theme.logo
        ? {
            ...item.theme.logo,
            position: draft.logoPosition,
            height: draft.logoHeight,
            opacity: draft.logoOpacity,
            onCoverOnly: draft.logoOnCoverOnly,
          }
        : undefined
      await onSave(item.theme.slug, {
        slug: item.theme.slug,
        name: draft.name.trim(),
        ...(draft.description.trim() && { description: draft.description.trim() }),
        scheme: draft.scheme,
        bg: draft.bg.trim(),
        ...(draft.bgGradient.trim() && { bgGradient: draft.bgGradient.trim() }),
        surface: draft.surface.trim(),
        border: draft.border.trim(),
        fg: draft.fg.trim(),
        muted: draft.muted.trim(),
        accent: draft.accent.trim(),
        ...(draft.accentSecondary.trim() && { accentSecondary: draft.accentSecondary.trim() }),
        ambientGlow: draft.ambientGlow,
        headingFont: draft.headingFont.trim(),
        ...(draft.bodyFont.trim() && { bodyFont: draft.bodyFont.trim() }),
        chartColors: draft.chartColors.map((c) => c.trim()).filter(Boolean),
        positive: draft.positive.trim(),
        negative: draft.negative.trim(),
        ...(logo && { logo }),
        ...(item.theme.fonts?.length && { fonts: item.theme.fonts }),
        ...(draft.footerText.trim() && { footerText: draft.footerText.trim() }),
      })
      setDirty(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save theme.')
    } finally {
      setSaving(false)
    }
  }

  const handleLogoPick = async (file: File | undefined) => {
    if (!file || !isCustom || !draft) return
    setBusyAsset(true)
    setError('')
    try {
      await onUploadLogo(item.theme.slug, file, {
        position: draft.logoPosition,
        height: draft.logoHeight,
        opacity: draft.logoOpacity,
        onCoverOnly: draft.logoOnCoverOnly,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload logo.')
    } finally {
      setBusyAsset(false)
    }
  }

  const handleFontPick = async (file: File | undefined) => {
    if (!file || !isCustom) return
    const family =
      fontFamily.trim() ||
      file.name
        .replace(/\.[^.]+$/, '')
        .replace(/[-_]+/g, ' ')
        .trim()
    setBusyAsset(true)
    setError('')
    try {
      await onUploadFont(item.theme.slug, file, { family, weight: fontWeight, style: fontStyle })
      setFontFamily('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload font.')
    } finally {
      setBusyAsset(false)
    }
  }

  return (
    <div className="sky-theme-details">
      <div className="sky-theme-details-preview">
        <ThemeMiniPreview
          theme={previewTheme}
          logoDataUri={isCustom ? item.theme.logoDataUri : undefined}
          logoPosition={draft?.logoPosition ?? (isCustom ? item.theme.logo?.position : undefined)}
          footerText={draft?.footerText ?? (isCustom ? item.theme.footerText : undefined)}
        />
      </div>

      <h2 className="sky-made-rail-title">{isCustom && draft ? draft.name || item.theme.name : item.theme.name}</h2>
      <p className="sky-made-rail-kind">
        {isCustom ? 'Custom theme' : 'Built-in theme'} · {item.theme.scheme === 'dark' ? 'Dark' : 'Light'}
        {isDefault ? ' · Default' : ''}
      </p>

      <div className="sky-made-acts">
        {!isDefault && (
          <Button variant="primary" size="sm" onClick={() => void onSetDefault(item.theme.slug)}>
            Set as default
          </Button>
        )}
        <Button
          size="sm"
          onClick={() =>
            onAsk(
              isCustom
                ? `Refine my "${item.theme.name}" slide theme (slug: ${item.theme.slug}): `
                : `Create a custom slide theme inspired by ${item.theme.name}: `,
            )
          }
        >
          {isCustom ? 'Refine in Chat' : 'Customize in Chat'}
        </Button>
        <Button size="sm" onClick={() => void onDuplicate(item)}>
          Duplicate
        </Button>
      </div>

      {error && (
        <p className="sky-made-why" role="alert">
          {error}
        </p>
      )}

      {!isCustom && (
        <section className="sky-made-sec">
          <h3>About</h3>
          <p>{item.theme.description}</p>
          <p className="sky-theme-hint">
            Built-in themes cannot be overwritten. Click <strong>Duplicate</strong> to make an editable custom copy with
            your own colors, fonts, and logo.
          </p>
        </section>
      )}

      {isCustom && draft && (
        <>
          {dirty && (
            <div className="sky-theme-save-bar">
              <Button variant="primary" size="sm" loading={saving} onClick={() => void handleSave()}>
                Save changes
              </Button>
              <Button
                variant="subtle"
                size="sm"
                disabled={saving}
                onClick={() => {
                  setDraft(draftOf(item.theme))
                  setDirty(false)
                  setError('')
                }}
              >
                Reset
              </Button>
            </div>
          )}

          <section className="sky-made-sec sky-theme-sec">
            <h3>Identity</h3>
            <TextInput
              size="xs"
              label="Theme name"
              value={draft.name}
              onChange={(e) => patch('name', e.currentTarget.value)}
            />
            <TextInput
              size="xs"
              label="When Sky should use it"
              placeholder="e.g. Executive & investor decks"
              value={draft.description}
              onChange={(e) => patch('description', e.currentTarget.value)}
            />
            <TextInput
              size="xs"
              label="Slide footer (optional)"
              placeholder="e.g. Atlas Labs · Confidential"
              value={draft.footerText}
              onChange={(e) => patch('footerText', e.currentTarget.value)}
            />
            <div className="sky-theme-row">
              <SegmentedControl
                size="xs"
                value={draft.scheme}
                onChange={(val) => patch('scheme', val as 'dark' | 'light')}
                data={[
                  { label: 'Dark', value: 'dark' },
                  { label: 'Light', value: 'light' },
                ]}
              />
              <Switch
                size="xs"
                label="Ambient glow"
                checked={draft.ambientGlow}
                onChange={(e) => patch('ambientGlow', e.currentTarget.checked)}
              />
            </div>
          </section>

          <section className="sky-made-sec sky-theme-sec">
            <h3>Logo</h3>
            <input
              ref={logoInputRef}
              type="file"
              hidden
              accept=".svg,.png,.webp,.jpg,.jpeg,image/svg+xml,image/png,image/webp,image/jpeg"
              onChange={(e) => {
                void handleLogoPick(e.currentTarget.files?.[0])
                e.currentTarget.value = ''
              }}
            />
            <div className="sky-theme-asset-bar">
              <Button size="xs" variant="secondary" loading={busyAsset} onClick={() => logoInputRef.current?.click()}>
                {item.theme.logo ? 'Replace logo' : 'Upload logo (SVG / PNG)'}
              </Button>
              {item.theme.logo && (
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  disabled={busyAsset}
                  onClick={() => void onRemoveLogo(item.theme.slug)}
                >
                  Remove
                </Button>
              )}
            </div>
            {item.theme.logo && (
              <div className="sky-theme-logo-opts">
                <Select
                  size="xs"
                  label="Placement"
                  allowDeselect={false}
                  value={draft.logoPosition}
                  onChange={(val) => val && patch('logoPosition', val as LogoPosition)}
                  data={[
                    { value: 'top-left', label: 'Top left' },
                    { value: 'top-right', label: 'Top right' },
                    { value: 'bottom-left', label: 'Bottom left' },
                    { value: 'bottom-right', label: 'Bottom right' },
                  ]}
                />
                <div>
                  <span className="sky-theme-field-label">Height ({draft.logoHeight}px)</span>
                  <Slider
                    size="xs"
                    min={14}
                    max={56}
                    value={draft.logoHeight}
                    onChange={(val) => patch('logoHeight', val)}
                  />
                </div>
                <div>
                  <span className="sky-theme-field-label">Opacity ({Math.round(draft.logoOpacity * 100)}%)</span>
                  <Slider
                    size="xs"
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={draft.logoOpacity}
                    onChange={(val) => patch('logoOpacity', val)}
                  />
                </div>
                <Switch
                  size="xs"
                  label="Show on cover slide only"
                  checked={draft.logoOnCoverOnly}
                  onChange={(e) => patch('logoOnCoverOnly', e.currentTarget.checked)}
                />
              </div>
            )}
          </section>

          <section className="sky-made-sec sky-theme-sec">
            <h3>Typography & Fonts</h3>
            <TextInput
              size="xs"
              label="Heading font stack"
              value={draft.headingFont}
              onChange={(e) => patch('headingFont', e.currentTarget.value)}
            />
            <TextInput
              size="xs"
              label="Body font stack"
              placeholder="-apple-system, BlinkMacSystemFont, sans-serif"
              value={draft.bodyFont}
              onChange={(e) => patch('bodyFont', e.currentTarget.value)}
            />

            {item.theme.fonts && item.theme.fonts.length > 0 && (
              <ul className="sky-theme-font-list">
                {item.theme.fonts.map((font) => (
                  <li key={font.filename}>
                    <span>
                      <strong>{font.family}</strong> · {font.weight} {font.style}
                    </span>
                    <button
                      type="button"
                      className="sky-showlink"
                      disabled={busyAsset}
                      onClick={() => void onRemoveFont(item.theme.slug, font.filename)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <input
              ref={fontInputRef}
              type="file"
              hidden
              accept=".woff2,.woff,.ttf,.otf"
              onChange={(e) => {
                void handleFontPick(e.currentTarget.files?.[0])
                e.currentTarget.value = ''
              }}
            />
            <div className="sky-theme-font-upload">
              <TextInput
                size="xs"
                placeholder="Font family name (optional)"
                value={fontFamily}
                onChange={(e) => setFontFamily(e.currentTarget.value)}
              />
              <div className="sky-theme-row">
                <Select
                  size="xs"
                  aria-label="Font weight"
                  allowDeselect={false}
                  value={fontWeight}
                  onChange={(val) => val && setFontWeight(val)}
                  data={['300', '400', '500', '600', '700', '800']}
                  style={{ width: 88 }}
                />
                <Select
                  size="xs"
                  aria-label="Font style"
                  allowDeselect={false}
                  value={fontStyle}
                  onChange={(val) => val && setFontStyle(val as 'normal' | 'italic')}
                  data={[
                    { value: 'normal', label: 'Normal' },
                    { value: 'italic', label: 'Italic' },
                  ]}
                  style={{ width: 96 }}
                />
                <Button size="xs" variant="secondary" loading={busyAsset} onClick={() => fontInputRef.current?.click()}>
                  Upload font
                </Button>
              </div>
            </div>
          </section>

          <section className="sky-made-sec sky-theme-sec">
            <h3>Colors & Atmosphere</h3>
            <div className="sky-theme-color-grid">
              <ColorField label="Background" value={draft.bg} onChange={(v) => patch('bg', v)} />
              <ColorField label="Surface" value={draft.surface} onChange={(v) => patch('surface', v)} />
              <ColorField label="Border" value={draft.border} onChange={(v) => patch('border', v)} />
              <ColorField label="Text" value={draft.fg} onChange={(v) => patch('fg', v)} />
              <ColorField label="Muted" value={draft.muted} onChange={(v) => patch('muted', v)} />
              <ColorField label="Accent" value={draft.accent} onChange={(v) => patch('accent', v)} />
              <ColorField
                label="Accent 2"
                value={draft.accentSecondary}
                placeholder="Optional"
                onChange={(v) => patch('accentSecondary', v)}
              />
            </div>
            <TextInput
              size="xs"
              label="Background gradient (optional CSS)"
              placeholder="radial-gradient(circle at 80% 15%, #231b4d 0%, #0e1020 72%)"
              value={draft.bgGradient}
              onChange={(e) => patch('bgGradient', e.currentTarget.value)}
            />
          </section>

          <section className="sky-made-sec sky-theme-sec">
            <h3>Chart Palette</h3>
            <div className="sky-theme-color-grid">
              {draft.chartColors.map((color, idx) => (
                <ColorField
                  key={idx}
                  label={`Series ${idx + 1}`}
                  value={color}
                  onChange={(next) => {
                    const updated = [...draft.chartColors]
                    updated[idx] = next
                    patch('chartColors', updated)
                  }}
                />
              ))}
              <ColorField label="Positive" value={draft.positive} onChange={(v) => patch('positive', v)} />
              <ColorField label="Negative" value={draft.negative} onChange={(v) => patch('negative', v)} />
            </div>
          </section>

          <section className="sky-made-sec">
            {confirmTrash ? (
              <div className="sky-theme-row">
                <Button color="red" size="xs" onClick={() => void onDelete(item.theme.slug, item.theme.name)}>
                  Confirm move to Trash
                </Button>
                <Button variant="subtle" size="xs" onClick={() => setConfirmTrash(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <button type="button" className="sky-showlink sky-made-delete" onClick={() => setConfirmTrash(true)}>
                Move to Trash
              </button>
            )}
          </section>
        </>
      )}
    </div>
  )
}
