import { Button, SegmentedControl, Select } from '@mantine/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BUILTIN_THEMES } from '#lib/views/themeTypes.ts'
import { createDeckChannel, type SyncedDeckState } from '../views/deckSync.ts'
import type { DeckReport, DeckTheme } from '../views/kit/context.ts'
import { useSlideThemes } from '../views/slideThemes.ts'
import { ViewFrame } from '../views/ViewFrame.tsx'
import './PresenterConsole.css'

export interface PresenterConsoleProps {
  title: string
  sessionKey: string
  viewEndpoint: string
  initialDeck: DeckReport
  initialSharedState: Record<string, unknown>
  stageStatus: string
  exportingPdf: boolean
  onReopenStage: () => void
  onExportPdf: (theme: DeckTheme, sharedState: Record<string, unknown>) => void
  onEnd: () => void
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function PresenterConsole({
  title,
  sessionKey,
  viewEndpoint,
  initialDeck,
  initialSharedState,
  stageStatus,
  exportingPdf,
  onReopenStage,
  onExportPdf,
  onEnd,
}: PresenterConsoleProps) {
  const slideThemes = useSlideThemes()
  const [index, setIndex] = useState(initialDeck.index)
  const [theme, setTheme] = useState<DeckTheme>(initialDeck.theme)
  const [sharedState, setSharedState] = useState<Record<string, unknown>>(initialSharedState)
  const [slides, setSlides] = useState(initialDeck.slides)
  const [slideCount, setSlideCount] = useState(initialDeck.slideCount)
  const [stageClosed, setStageClosed] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [notesSize, setNotesSize] = useState(18)

  const channelRef = useRef<ReturnType<typeof createDeckChannel> | null>(null)
  const stateRef = useRef<SyncedDeckState>({ index, theme, sharedState })
  stateRef.current = { index, theme, sharedState }

  useEffect(() => {
    const timer = window.setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const channel = createDeckChannel(sessionKey, (event) => {
      if (event.type === 'hello') {
        setStageClosed(false)
        channel.post({ type: 'state', state: stateRef.current })
      } else if (event.type === 'closed') {
        setStageClosed(true)
      } else if (event.type === 'state' && event.state) {
        setStageClosed(false)
        if (event.state.index !== undefined) setIndex(event.state.index)
        if (event.state.theme !== undefined) setTheme(event.state.theme)
        if (event.state.sharedState) {
          setSharedState((prev) => ({ ...prev, ...event.state.sharedState }))
        }
      }
    })
    channelRef.current = channel
    channel.post({ type: 'state', state: stateRef.current })
    return () => {
      channel.close()
      channelRef.current = null
    }
  }, [sessionKey])

  const broadcast = useCallback((patch: SyncedDeckState) => {
    channelRef.current?.post({ type: 'state', state: patch })
  }, [])

  const goTo = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(Math.max(0, slideCount - 1), next))
      if (clamped === index) return
      setIndex(clamped)
      broadcast({ index: clamped, theme })
    },
    [slideCount, index, theme, broadcast],
  )

  const changeTheme = useCallback(
    (next: DeckTheme) => {
      setTheme(next)
      broadcast({ index, theme: next })
    },
    [index, broadcast],
  )

  const handleSharedChange = useCallback(
    (key: string, value: unknown) => {
      setSharedState((prev) => ({ ...prev, [key]: value }))
      broadcast({ sharedState: { [key]: value } })
    },
    [broadcast],
  )

  const handleDeckMeta = useCallback((report: DeckReport) => {
    if (report.slideCount > 0) setSlideCount(report.slideCount)
    if (report.slides.length > 0) setSlides(report.slides)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
        event.preventDefault()
        goTo(index + 1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        goTo(index - 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goTo, index])

  const handleEnd = () => {
    channelRef.current?.post({ type: 'close-stage' })
    onEnd()
  }

  const currentMeta = slides[index]
  const nextMeta = slides[index + 1]
  const deckSync = { index, theme, sharedState }

  return (
    <section className="sky-presenter" aria-label={`Presenter Console · ${title}`}>
      <div className="sky-presenter-bar">
        <div className="sky-presenter-status">
          <span className="sky-presenter-dot" data-closed={stageClosed || undefined} aria-hidden="true" />
          <span>{stageClosed ? 'Stage window closed' : stageStatus}</span>
          <button
            type="button"
            className="sky-presenter-timer"
            title="Click to reset timer"
            onClick={() => setElapsed(0)}
          >
            {formatTimer(elapsed)}
          </button>
        </div>

        <div className="sky-presenter-controls">
          {slideThemes.themes.length === 0 ? (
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
          ) : (
            <Select
              size="xs"
              aria-label="Slide theme"
              allowDeselect={false}
              value={theme}
              onChange={(val) => val && changeTheme(val)}
              data={[
                {
                  group: 'Custom Themes',
                  items: slideThemes.themes.map((t) => ({ value: t.slug, label: t.name })),
                },
                {
                  group: 'Built-in',
                  items: BUILTIN_THEMES.map((b) => ({ value: b.slug, label: b.name })),
                },
              ]}
              styles={{ input: { minWidth: 150 } }}
            />
          )}
          <Button variant="subtle" size="xs" loading={exportingPdf} onClick={() => onExportPdf(theme, sharedState)}>
            Export PDF
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              setStageClosed(false)
              onReopenStage()
            }}
          >
            Re-open Stage
          </Button>
          <Button color="red" variant="light" size="xs" onClick={handleEnd}>
            End presentation
          </Button>
        </div>
      </div>

      <div className="sky-presenter-grid">
        <div className="sky-presenter-main">
          <div className="sky-presenter-col-label">
            <span>
              Live Slide · {String(index + 1).padStart(2, '0')} / {String(slideCount).padStart(2, '0')}
            </span>
            <div className="sky-presenter-step-btns">
              <Button variant="secondary" size="xs" disabled={index === 0} onClick={() => goTo(index - 1)}>
                ← Prev
              </Button>
              <Button variant="primary" size="xs" disabled={index >= slideCount - 1} onClick={() => goTo(index + 1)}>
                Next →
              </Button>
            </div>
          </div>

          <div className="sky-presenter-stage-card">
            <ViewFrame
              endpoint={viewEndpoint}
              title={`${title} · Live slide`}
              renderMode="presenter-current"
              deckSync={deckSync}
              onDeckChange={handleDeckMeta}
              onSharedStateChange={handleSharedChange}
            />
          </div>

          <div className="sky-presenter-filmstrip" role="tablist" aria-label="Jump to slide">
            {slides.map((s, idx) => (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={idx === index}
                className={`sky-presenter-pill ${idx === index ? 'active' : ''}`}
                onClick={() => goTo(idx)}
              >
                <span>{String(idx + 1).padStart(2, '0')}</span>
                <span>{(s.kicker || s.title || `Slide ${idx + 1}`).replace(/^\d+\s*·\s*/, '')}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="sky-presenter-side">
          <div className="sky-presenter-col-label">
            <span>Up Next</span>
            {nextMeta?.title && <span className="sky-presenter-next-title">{nextMeta.title}</span>}
          </div>

          <div className="sky-presenter-next-card">
            <ViewFrame
              endpoint={viewEndpoint}
              title={`${title} · Up next`}
              renderMode="presenter-next"
              deckSync={deckSync}
            />
          </div>

          <div className="sky-presenter-notes-card">
            <div className="sky-presenter-col-label">
              <span>Speaker Notes</span>
              <div className="sky-presenter-font-btns">
                <button
                  type="button"
                  aria-label="Decrease speaker notes text size"
                  onClick={() => setNotesSize((n) => Math.max(14, n - 2))}
                >
                  A−
                </button>
                <button
                  type="button"
                  aria-label="Increase speaker notes text size"
                  onClick={() => setNotesSize((n) => Math.min(28, n + 2))}
                >
                  A+
                </button>
              </div>
            </div>
            <div className="sky-presenter-notes-body" style={{ fontSize: notesSize }}>
              {currentMeta?.notes.length ? (
                currentMeta.notes.map((line, i) => <p key={i}>{line}</p>)
              ) : (
                <p className="sky-presenter-notes-empty">No speaker notes on this slide.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
