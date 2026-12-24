import { useMantineColorScheme } from '@mantine/core'
import { applyTextSize, type SettingsData, type TextSize, type Theme, type useSettings } from './settings.tsx'
import { Block } from './settingsBlocks.tsx'
import './AppearancePane.css'

const THEME_OPTIONS: ReadonlyArray<{ value: Theme; label: string; hint: string }> = [
  { value: 'system', label: 'System', hint: 'Matches your device' },
  { value: 'light', label: 'Light', hint: 'Bright and crisp' },
  { value: 'dark', label: 'Dark', hint: 'Low-glare palette' },
]

const TEXT_SIZE_OPTIONS: ReadonlyArray<{ value: TextSize; label: string; hint: string; badge: string }> = [
  { value: 'default', label: 'Default', hint: 'Standard workspace scale', badge: '100%' },
  { value: 'large', label: 'Larger', hint: 'Roomier reading everywhere', badge: '115%' },
]

function MiniWindow({ mode }: { mode: 'light' | 'dark' }) {
  return (
    <span className="sky-appear-window" data-mode={mode} aria-hidden="true">
      <span className="sky-appear-win-side">
        <span className="sky-appear-win-brand" />
        <span className="sky-appear-win-nav" data-active="true" />
        <span className="sky-appear-win-nav" />
        <span className="sky-appear-win-nav" />
      </span>
      <span className="sky-appear-win-main">
        <span className="sky-appear-win-title" />
        <span className="sky-appear-win-card">
          <span className="sky-appear-win-line" data-accent="true" />
          <span className="sky-appear-win-line" />
        </span>
        <span className="sky-appear-win-line" data-short="true" />
      </span>
    </span>
  )
}

function ThemePreview({ theme }: { theme: Theme }) {
  if (theme === 'system') {
    return (
      <span className="sky-appear-preview sky-appear-preview-split" aria-hidden="true">
        <span className="sky-appear-half sky-appear-half-light">
          <MiniWindow mode="light" />
        </span>
        <span className="sky-appear-half sky-appear-half-dark">
          <MiniWindow mode="dark" />
        </span>
      </span>
    )
  }
  return (
    <span className="sky-appear-preview" aria-hidden="true">
      <MiniWindow mode={theme} />
    </span>
  )
}

function CheckMark() {
  return (
    <span className="sky-appear-check" aria-hidden="true">
      <svg
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m3.5 8.5 3 3 6-6.5" />
      </svg>
    </span>
  )
}

export function AppearancePane({
  data,
  change,
}: {
  data: SettingsData
  change: ReturnType<typeof useSettings>['change']
}) {
  const { setColorScheme } = useMantineColorScheme()

  const selectTheme = (theme: Theme) => {
    setColorScheme(theme === 'system' ? 'auto' : theme)
    change('web.theme', theme, (current) => ({ ...current, theme }))
  }

  const selectTextSize = (textSize: TextSize) => {
    applyTextSize(textSize)
    change('web.textSize', textSize, (current) => ({ ...current, textSize }))
  }

  return (
    <>
      <Block head="Theme" note="Follow the system appearance automatically, or choose a fixed look.">
        <div className="sky-appear-grid" role="radiogroup" aria-label="Theme">
          {THEME_OPTIONS.map((option) => {
            const selected = data.theme === option.value
            return (
              <label key={option.value} className="sky-appear-card" data-selected={selected || undefined}>
                <input
                  type="radio"
                  name="sky-theme"
                  value={option.value}
                  checked={selected}
                  onChange={() => selectTheme(option.value)}
                />
                <ThemePreview theme={option.value} />
                <span className="sky-appear-card-foot">
                  <span className="sky-appear-card-copy">
                    <strong>{option.label}</strong>
                    <small>{option.hint}</small>
                  </span>
                  <CheckMark />
                </span>
              </label>
            )
          })}
        </div>
      </Block>

      <Block head="Text Size" note="Everything scales together — navigation, lists, and notes.">
        <div className="sky-appear-grid sky-appear-grid-size" role="radiogroup" aria-label="Text size">
          {TEXT_SIZE_OPTIONS.map((option) => {
            const selected = data.textSize === option.value
            return (
              <label
                key={option.value}
                className="sky-appear-card sky-appear-size-card"
                data-selected={selected || undefined}
              >
                <input
                  type="radio"
                  name="sky-text-size"
                  value={option.value}
                  checked={selected}
                  onChange={() => selectTextSize(option.value)}
                />
                <span className="sky-appear-size-sample" data-size={option.value} aria-hidden="true">
                  <span className="sky-appear-size-aa">Aa</span>
                  <span className="sky-appear-size-lines">
                    <strong>Today’s priorities</strong>
                    <span>Keep the morning clear for deep work.</span>
                  </span>
                </span>
                <span className="sky-appear-card-foot">
                  <span className="sky-appear-card-copy">
                    <strong>{option.label}</strong>
                    <small>
                      {option.hint} · {option.badge}
                    </small>
                  </span>
                  <CheckMark />
                </span>
              </label>
            )
          })}
        </div>
      </Block>
    </>
  )
}
