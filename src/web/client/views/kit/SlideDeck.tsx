import { StaticChartPreviewProvider } from '@bklit/ui'
import { Badge, SegmentedControl } from '@mantine/core'
import {
  Children,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type DeckTheme, useSkyView } from './context.ts'

export type SlideLayout = 'cover' | 'chart' | 'split' | 'content' | 'decision'

export interface SlideProps {
  kicker?: string
  title?: string
  subtitle?: string
  badge?: string
  callout?: string
  calloutTone?: 'positive' | 'negative' | 'neutral'
  notes?: string | string[]
  layout?: SlideLayout
  aside?: ReactNode
  children?: ReactNode
}

export function Slide({ children }: SlideProps) {
  return <>{children}</>
}

export interface SlideMetricItem {
  label: string
  value: string | number
  tone?: 'positive' | 'negative' | 'neutral'
  note?: string
}

export function SlideMetrics({ items }: { items: readonly SlideMetricItem[] }) {
  if (!items.length) return null
  return (
    <div
      className="sky-slide-kpi-grid"
      style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, items.length))}, minmax(0, 1fr))` }}
    >
      {items.map((item, idx) => (
        <div key={idx} className="sky-slide-kpi-box">
          <span className="sky-slide-kpi-label">{item.label}</span>
          <div className="sky-slide-kpi-num" data-tone={item.tone}>
            {item.value}
          </div>
          {item.note && <span className="sky-slide-kpi-note">{item.note}</span>}
        </div>
      ))}
    </div>
  )
}

export interface SlideDeckProps {
  title?: string
  defaultTheme?: DeckTheme
  children?: ReactNode
}

interface NormalizedSlide extends SlideProps {
  notesList: string[]
}

function normalizeNotes(notes?: string | string[]): string[] {
  if (!notes) return []
  const list = Array.isArray(notes) ? notes : notes.split(/\n+/)
  return list.map((s) => s.trim()).filter(Boolean)
}

function collectSlides(children: ReactNode): NormalizedSlide[] {
  const out: NormalizedSlide[] = []
  const visit = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return
      if (child.type === Fragment) {
        visit((child as ReactElement<{ children?: ReactNode }>).props.children)
        return
      }
      if (child.type === Slide) {
        const props = (child as ReactElement<SlideProps>).props
        out.push({ ...props, notesList: normalizeNotes(props.notes) })
      }
    })
  }
  visit(children)
  return out
}

function SlideCanvasContent({ slide }: { slide: NormalizedSlide }) {
  const layout = slide.layout ?? 'content'

  if (layout === 'cover') {
    return (
      <div className="sky-slide-cover">
        <div className="sky-slide-cover-top">
          {slide.badge && (
            <Badge className="sky-slide-cover-badge" variant="light" color="blue" size="md">
              {slide.badge}
            </Badge>
          )}
          {slide.title && <h2 className="sky-slide-hero-title">{slide.title}</h2>}
          {slide.subtitle && <p className="sky-slide-hero-sub">{slide.subtitle}</p>}
        </div>
        {slide.children && <div className="sky-slide-cover-bottom">{slide.children}</div>}
      </div>
    )
  }

  if (layout === 'split') {
    return (
      <div className="sky-slide-split">
        <div className="sky-slide-split-left">
          {slide.title && <h2 className="sky-slide-headline">{slide.title}</h2>}
          {slide.subtitle && <p className="sky-slide-deck-sub">{slide.subtitle}</p>}
          {slide.callout && (
            <div className="sky-slide-big-callout" data-tone={slide.calloutTone}>
              {slide.callout}
            </div>
          )}
          {slide.aside && <div className="sky-slide-aside">{slide.aside}</div>}
        </div>
        <div className="sky-slide-split-right">{slide.children}</div>
      </div>
    )
  }

  if (layout === 'decision') {
    return (
      <div className="sky-slide-decision">
        <div className="sky-slide-decision-head">
          {slide.title && <h2 className="sky-slide-headline">{slide.title}</h2>}
          {slide.subtitle && <p className="sky-slide-deck-sub">{slide.subtitle}</p>}
        </div>
        <div className="sky-slide-decision-body">{slide.children}</div>
      </div>
    )
  }

  return (
    <div className="sky-slide-layout-main">
      {(slide.title || slide.subtitle || slide.callout) && (
        <div className="sky-slide-claim-row">
          <div className="sky-slide-claim-copy">
            {slide.title && <h2 className="sky-slide-headline">{slide.title}</h2>}
            {slide.subtitle && <p className="sky-slide-deck-sub">{slide.subtitle}</p>}
          </div>
          {slide.callout && (
            <div className="sky-slide-big-callout" data-tone={slide.calloutTone}>
              {slide.callout}
            </div>
          )}
        </div>
      )}
      <div className="sky-slide-content-fill">{slide.children}</div>
    </div>
  )
}

function SlideSurface({
  slide,
  index,
  total,
  theme,
  className = '',
  style,
  stageRef,
  animateDirection,
}: {
  slide: NormalizedSlide
  index: number
  total: number
  theme: DeckTheme
  className?: string
  style?: React.CSSProperties
  stageRef?: React.RefObject<HTMLDivElement | null>
  animateDirection?: number
}) {
  const colorScheme = theme === 'keynote' ? 'dark' : theme === 'editorial' ? 'light' : undefined
  return (
    <div
      ref={stageRef}
      className={`sky-slide-stage theme-${theme} ${className}`.trim()}
      data-mantine-color-scheme={colorScheme}
      style={style}
    >
      {theme === 'keynote' && <div className="sky-slide-ambient" aria-hidden="true" />}
      <div className="sky-slide-chrome-top">
        <span className="sky-slide-kicker">{slide.kicker ?? ''}</span>
        <span className="sky-slide-counter">
          {String(index + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
        </span>
      </div>
      <div className="sky-slide-body">
        <div
          key={animateDirection !== undefined ? `${index}` : undefined}
          className="sky-slide-frame"
          data-enter={animateDirection !== undefined ? (animateDirection >= 0 ? 'next' : 'prev') : undefined}
        >
          <SlideCanvasContent slide={slide} />
        </div>
      </div>
      <div className="sky-slide-progress-track">
        <div className="sky-slide-progress-fill" style={{ width: `${((index + 1) / Math.max(1, total)) * 100}%` }} />
      </div>
    </div>
  )
}

const BASE_W = 1120
const BASE_H = 630

function ScaledSlideFrame({
  slide,
  index,
  total,
  theme,
  interactive = false,
  animateDirection,
}: {
  slide: NormalizedSlide
  index: number
  total: number
  theme: DeckTheme
  interactive?: boolean
  animateDirection?: number
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(0.5)

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const w = el.clientWidth
      if (w > 0) setScale(w / BASE_W)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const surface = (
    <SlideSurface
      slide={slide}
      index={index}
      total={total}
      theme={theme}
      className="sky-slide-scaled-inner"
      animateDirection={interactive ? animateDirection : undefined}
      style={{
        width: BASE_W,
        height: BASE_H,
        transform: `scale(${scale})`,
        transformOrigin: 'top left',
      }}
    />
  )

  return (
    <div className="sky-slide-scaled-viewport" data-static={!interactive || undefined} ref={wrapRef}>
      {interactive ? surface : <StaticChartPreviewProvider>{surface}</StaticChartPreviewProvider>}
    </div>
  )
}

const DECK_THEMES: readonly DeckTheme[] = ['keynote', 'editorial', 'sky']

function nextDeckTheme(theme: DeckTheme): DeckTheme {
  const idx = DECK_THEMES.indexOf(theme)
  return DECK_THEMES[(idx + 1) % DECK_THEMES.length]!
}

function deckThemeShortLabel(theme: DeckTheme): string {
  if (theme === 'editorial') return 'Paper'
  if (theme === 'sky') return 'Sky'
  return 'Dark'
}

export function SlideDeck({ title, defaultTheme = 'keynote', children }: SlideDeckProps) {
  const { renderMode, deckSync, reportDeck, requestCloseStage } = useSkyView()
  const slides = useMemo(() => collectSlides(children), [children])
  const count = slides.length
  const [localIndex, setLocalIndex] = useState(0)
  const [localTheme, setLocalTheme] = useState<DeckTheme>(defaultTheme)
  const [direction, setDirection] = useState(1)
  const [viewMode, setViewMode] = useState<'stage' | 'grid'>('stage')
  const [showNotes, setShowNotes] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)

  const index = Math.max(0, Math.min(count - 1, deckSync.index ?? localIndex))
  const theme: DeckTheme = deckSync.theme ?? localTheme
  const current = slides[index]
  const hasNotes = slides.some((s) => s.notesList.length > 0)

  const slidesMeta = useMemo(
    () => slides.map((s) => ({ kicker: s.kicker, title: s.title, notes: s.notesList })),
    [slides],
  )

  const syncHost = useCallback(
    (nextIndex: number, nextTheme: DeckTheme, userAction = false) => {
      reportDeck({
        title,
        index: nextIndex,
        slideCount: count,
        theme: nextTheme,
        slides: slidesMeta,
        userAction,
      })
    },
    [reportDeck, title, count, slidesMeta],
  )

  useEffect(() => {
    if (count > 0) syncHost(index, theme, false)
  }, [count, index, theme, syncHost])

  useEffect(() => {
    if (renderMode !== 'print') return
    const raf = requestAnimationFrame(() => {
      document.documentElement.dataset.skyPrintReady = 'true'
    })
    return () => cancelAnimationFrame(raf)
  }, [renderMode, count, theme])

  const goTo = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(count - 1, next))
      if (clamped === index) return
      setDirection(clamped > index ? 1 : -1)
      setLocalIndex(clamped)
      syncHost(clamped, theme, true)
    },
    [count, index, theme, syncHost],
  )

  const changeTheme = useCallback(
    (next: DeckTheme) => {
      setLocalTheme(next)
      syncHost(index, next, true)
    },
    [index, syncHost],
  )

  useEffect(() => {
    if (renderMode !== 'stage' && renderMode !== 'interactive') return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key === 'ArrowRight' || event.key === 'PageDown' || (event.key === ' ' && renderMode === 'stage')) {
        event.preventDefault()
        goTo(index + 1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        goTo(index - 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [renderMode, goTo, index])

  if (!count || !current) return null

  if (renderMode === 'print') {
    return (
      <StaticChartPreviewProvider>
        <div className="sky-slide-print-deck">
          {slides.map((slide, idx) => (
            <div key={idx} className="sky-slide-print-page">
              <SlideSurface slide={slide} index={idx} total={count} theme={theme} className="sky-slide-print-stage" />
            </div>
          ))}
        </div>
      </StaticChartPreviewProvider>
    )
  }

  if (renderMode === 'stage') {
    return (
      <div className="sky-slide-stage-root">
        <SlideSurface
          slide={current}
          index={index}
          total={count}
          theme={theme}
          className="sky-slide-fluid"
          animateDirection={direction}
          stageRef={stageRef}
        />
        <div className="sky-slide-stage-hotspot">
          <div className="sky-slide-hover-bar">
            <button
              type="button"
              className="sky-slide-hover-btn"
              disabled={index === 0}
              aria-label="Previous slide"
              onClick={() => goTo(index - 1)}
            >
              ‹
            </button>
            <span className="sky-slide-hover-count">
              {String(index + 1).padStart(2, '0')} / {String(count).padStart(2, '0')}
            </span>
            <button
              type="button"
              className="sky-slide-hover-btn"
              disabled={index >= count - 1}
              aria-label="Next slide"
              onClick={() => goTo(index + 1)}
            >
              ›
            </button>
            <button
              type="button"
              className="sky-slide-hover-btn sky-slide-hover-theme"
              aria-label={`Switch slide theme (current: ${deckThemeShortLabel(theme)})`}
              title="Switch theme"
              onClick={() => changeTheme(nextDeckTheme(theme))}
            >
              {deckThemeShortLabel(theme)}
            </button>
            <button
              type="button"
              className="sky-slide-hover-btn"
              aria-label="Toggle fullscreen"
              title="Fullscreen"
              onClick={() => {
                if (document.fullscreenElement) void document.exitFullscreen()
                else void document.documentElement.requestFullscreen?.()
              }}
            >
              ⤢
            </button>
            <button
              type="button"
              className="sky-slide-hover-btn sky-slide-hover-close"
              aria-label="Close stage"
              title="Close stage"
              onClick={requestCloseStage}
            >
              ✕
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (renderMode === 'presenter-current') {
    return (
      <div className="sky-slide-presenter-wrap">
        <ScaledSlideFrame
          slide={current}
          index={index}
          total={count}
          theme={theme}
          interactive
          animateDirection={direction}
        />
      </div>
    )
  }

  if (renderMode === 'presenter-next') {
    const nextSlide = slides[index + 1]
    if (!nextSlide) {
      return <div className="sky-slide-end-card">End of presentation</div>
    }
    return (
      <div className="sky-slide-presenter-wrap">
        <ScaledSlideFrame slide={nextSlide} index={index + 1} total={count} theme={theme} />
      </div>
    )
  }

  return (
    <div className="sky-slide-deck">
      <div className="sky-slide-toolbar">
        <SegmentedControl
          size="xs"
          value={theme}
          onChange={(val) => changeTheme(val as DeckTheme)}
          data={[
            { label: 'Keynote Dark', value: 'keynote' },
            { label: 'Editorial Paper', value: 'editorial' },
            { label: 'Sky', value: 'sky' },
          ]}
        />
        <div className="sky-slide-toolbar-right">
          <button
            type="button"
            className="sky-vk-chip"
            data-active={viewMode === 'grid' || undefined}
            onClick={() => setViewMode((m) => (m === 'stage' ? 'grid' : 'stage'))}
          >
            {viewMode === 'grid' ? 'Stage' : 'Grid'}
          </button>
          {hasNotes && viewMode === 'stage' && (
            <button
              type="button"
              className="sky-vk-chip"
              data-active={showNotes || undefined}
              onClick={() => setShowNotes((v) => !v)}
            >
              Notes
            </button>
          )}
        </div>
      </div>

      {viewMode === 'grid' ? (
        <div className="sky-slide-overview-grid">
          {slides.map((slide, idx) => (
            <button
              key={idx}
              type="button"
              className={`sky-slide-preview-card ${idx === index ? 'active' : ''}`}
              aria-label={`Open slide ${idx + 1}: ${slide.title ?? slide.kicker ?? ''}`}
              onClick={() => {
                goTo(idx)
                setViewMode('stage')
              }}
            >
              <ScaledSlideFrame slide={slide} index={idx} total={count} theme={theme} />
              <div className="sky-slide-preview-caption">
                <span className="sky-slide-preview-idx">{String(idx + 1).padStart(2, '0')}</span>
                <span className="sky-slide-preview-name">{slide.title || slide.kicker || `Slide ${idx + 1}`}</span>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <>
          <SlideSurface
            slide={current}
            index={index}
            total={count}
            theme={theme}
            animateDirection={direction}
            stageRef={stageRef}
          />

          <div className="sky-slide-dock">
            <div className="sky-slide-filmstrip" role="tablist" aria-label="Slides">
              {slides.map((slide, idx) => (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={idx === index}
                  className={`sky-slide-film-pill ${idx === index ? 'active' : ''}`}
                  onClick={() => goTo(idx)}
                >
                  <span className="sky-slide-film-idx">{String(idx + 1).padStart(2, '0')}</span>
                  <span>{(slide.kicker || slide.title || `Slide ${idx + 1}`).replace(/^\d+\s*·\s*/, '')}</span>
                </button>
              ))}
            </div>
            <div className="sky-slide-nav-btns">
              <button type="button" className="sky-vk-chip" disabled={index === 0} onClick={() => goTo(index - 1)}>
                ← Prev
              </button>
              <button
                type="button"
                className="sky-vk-chip"
                disabled={index >= count - 1}
                onClick={() => goTo(index + 1)}
              >
                Next →
              </button>
            </div>
          </div>

          {showNotes && current.notesList.length > 0 && (
            <div className="sky-slide-notes-panel" aria-label="Speaker notes">
              <span className="sky-slide-notes-label">Speaker notes</span>
              {current.notesList.map((note, idx) => (
                <p key={idx}>{note}</p>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
