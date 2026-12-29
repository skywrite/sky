import { Badge, Button, useComputedColorScheme } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { InlineMediaRef, ViewDraftAnswer } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { exportCompiledDeckPdf, popOutDeck } from './deckSync.ts'
import { type KeepAppPayload, keepViewAsApp, type SavedAppLink } from './InlineViewCard.tsx'
import type { DeckReport } from './kit/context.ts'
import { ViewFrame } from './ViewFrame.tsx'
import './SplitViewCanvas.css'

export interface SplitViewCanvasProps {
  title: string
  endpoint?: string
  compileInput?: {
    title?: string
    code: string
    data?: string
    inlineMedia?: InlineMediaRef[]
    mediaSlug?: string
  }
  savePayload?: KeepAppPayload
  initialApp?: SavedAppLink
  manageHref?: string
  manageLabel?: string
  onClose: () => void
  onSubmitAnswer?: (answer: ViewDraftAnswer) => void
  onOpenApp?: (href: string) => void
}

export function SplitViewCanvas({
  title,
  endpoint,
  compileInput,
  savePayload,
  initialApp,
  manageHref,
  manageLabel,
  onClose,
  onSubmitAnswer,
  onOpenApp,
}: SplitViewCanvasProps) {
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })
  const [answer, setAnswer] = useState<ViewDraftAnswer | null>(null)
  const [deckInfo, setDeckInfo] = useState<DeckReport | null>(null)
  const [sharedState, setSharedState] = useState<Record<string, unknown>>({})
  const [saving, setSaving] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [poppingOut, setPoppingOut] = useState(false)
  const [keptApp, setKeptApp] = useState<SavedAppLink | null>(initialApp ?? null)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (initialApp) setKeptApp(initialApp)
  }, [initialApp?.slug, initialApp?.href, initialApp?.ownerKey])

  const ensureSaved = useCallback(async (): Promise<SavedAppLink> => {
    if (keptApp) return keptApp
    if (!savePayload) throw new Error('Could not save this view.')
    const saved = await keepViewAsApp({
      ...savePayload,
      ...(deckInfo ? { kind: 'slides' as const } : {}),
    })
    setKeptApp(saved)
    return saved
  }, [keptApp, savePayload, deckInfo])

  const handleKeep = async () => {
    if (!savePayload || saving) return
    setSaving(true)
    setSaveError(null)
    try {
      await ensureSaved()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save App.')
    } finally {
      setSaving(false)
    }
  }

  const handlePopOut = async () => {
    if (!deckInfo || poppingOut || (!keptApp && !savePayload)) return
    setPoppingOut(true)
    setSaveError(null)
    try {
      const result = await popOutDeck({
        slug: keptApp?.slug,
        ownerKey: keptApp?.ownerKey,
        kind: 'slides',
        ensureSaved: keptApp ? undefined : ensureSaved,
        state: { index: deckInfo.index, theme: deckInfo.theme, sharedState },
      })
      if (!result.ok && result.error) setSaveError(result.error)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not pop out deck.')
    } finally {
      setPoppingOut(false)
    }
  }

  const handleExportPdf = async () => {
    if (exportingPdf || (!compileInput && !savePayload)) return
    setExportingPdf(true)
    setSaveError(null)
    try {
      const source = compileInput ?? {
        title: savePayload?.title,
        code: savePayload!.code,
        data: savePayload?.data,
        inlineMedia: savePayload?.inlineMedia,
        mediaSlug: savePayload?.mediaSlug ?? keptApp?.slug,
      }
      await exportCompiledDeckPdf({
        title: source.title ?? title,
        code: source.code,
        data: source.data,
        inlineMedia: source.inlineMedia,
        mediaSlug: source.mediaSlug ?? keptApp?.slug,
        theme: deckInfo?.theme,
        sharedState,
        colorScheme,
      })
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not export PDF.')
    } finally {
      setExportingPdf(false)
    }
  }

  const handleSharedStateChange = useCallback((key: string, value: unknown) => {
    setSharedState((prev) => ({ ...prev, [key]: value }))
  }, [])

  return (
    <aside className="sky-split-canvas" aria-label={title}>
      <header className="sky-split-canvas-head">
        <div className="sky-split-canvas-title">
          <Badge variant="light" color={deckInfo ? 'blue' : 'teal'} size="xs">
            {deckInfo ? `${deckInfo.slideCount} Slides` : 'Live View'}
          </Badge>
          <h2>{title}</h2>
        </div>
        <div className="sky-split-canvas-actions">
          {deckInfo && (keptApp || savePayload) && (
            <Button variant="secondary" size="xs" loading={poppingOut} onClick={() => void handlePopOut()}>
              Pop out
            </Button>
          )}
          {deckInfo && (compileInput || savePayload) && (
            <Button variant="secondary" size="xs" loading={exportingPdf} onClick={() => void handleExportPdf()}>
              Export PDF
            </Button>
          )}
          {manageHref && (
            <a
              href={manageHref}
              className="sky-inline-view-chip"
              data-kept="true"
              onClick={(event) => {
                if (onOpenApp) inPlace(event, () => onOpenApp(manageHref))
              }}
            >
              {manageLabel ?? 'Manage →'}
            </a>
          )}
          {(keptApp || savePayload) &&
            (keptApp ? (
              <a
                href={keptApp.href}
                className="sky-inline-view-chip"
                data-kept="true"
                onClick={(event) => {
                  if (onOpenApp) inPlace(event, () => onOpenApp(keptApp.href))
                }}
              >
                {deckInfo || keptApp.kind === 'slides' ? 'Open Slides →' : '✓ Open App →'}
              </a>
            ) : (
              <Button variant="primary" size="xs" loading={saving} onClick={() => void handleKeep()}>
                {deckInfo ? 'Save to Sky Made' : 'Keep as App'}
              </Button>
            ))}
          <Button variant="secondary" size="xs" onClick={onClose}>
            Close
          </Button>
        </div>
      </header>

      <div className="sky-split-canvas-body">
        <div className="sky-split-canvas-surface">
          <ViewFrame
            endpoint={endpoint}
            compileInput={compileInput}
            title={title}
            onAnswerChange={setAnswer}
            onDeckChange={setDeckInfo}
            onSharedStateChange={handleSharedStateChange}
          />
        </div>
        {saveError && (
          <p className="sky-inline-view-error" role="alert">
            {saveError}
          </p>
        )}
      </div>

      {answer && onSubmitAnswer && (
        <footer className="sky-split-canvas-foot">
          <Button variant="primary" size="sm" disabled={answer.ready === false} onClick={() => onSubmitAnswer(answer)}>
            {answer.label ?? 'Send to chat'}
          </Button>
        </footer>
      )}
    </aside>
  )
}
