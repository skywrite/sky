import { Badge, Button, useComputedColorScheme } from '@mantine/core'
import { useCallback, useState } from 'react'
import type { ViewDraftAnswer } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { triggerBlobDownload } from './deckSync.ts'
import { type KeepAppPayload, keepViewAsApp } from './InlineViewCard.tsx'
import type { DeckReport } from './kit/context.ts'
import { ViewFrame } from './ViewFrame.tsx'
import './SplitViewCanvas.css'

export interface SplitViewCanvasProps {
  title: string
  endpoint?: string
  compileInput?: { title?: string; code: string; data?: string }
  savePayload?: KeepAppPayload
  onClose: () => void
  onSubmitAnswer?: (answer: ViewDraftAnswer) => void
  onOpenApp?: (href: string) => void
}

export function SplitViewCanvas({
  title,
  endpoint,
  compileInput,
  savePayload,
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
  const [keptHref, setKeptHref] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  const handleKeep = async () => {
    if (!savePayload || saving) return
    setSaving(true)
    setSaveError(null)
    try {
      const { href } = await keepViewAsApp(savePayload)
      setKeptHref(href)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save App.')
    } finally {
      setSaving(false)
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
      }
      const res = await fetch('/apps/_api/compile/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: source.title ?? title,
          code: source.code,
          ...(source.data !== undefined && { data: source.data }),
          ...(deckInfo?.theme && { theme: deckInfo.theme }),
          sharedState,
          colorScheme,
        }),
      })
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null
        throw new Error(json?.message || 'Could not export PDF.')
      }
      const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
      triggerBlobDownload(`${slug || 'slides'}.pdf`, await res.blob())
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
          {deckInfo && (compileInput || savePayload) && (
            <Button variant="secondary" size="xs" loading={exportingPdf} onClick={() => void handleExportPdf()}>
              Export PDF
            </Button>
          )}
          {savePayload &&
            (keptHref ? (
              <a
                href={keptHref}
                className="sky-inline-view-chip"
                data-kept="true"
                onClick={(event) => {
                  if (onOpenApp) inPlace(event, () => onOpenApp(keptHref))
                }}
              >
                ✓ Open App →
              </a>
            ) : (
              <Button variant="primary" size="xs" loading={saving} onClick={() => void handleKeep()}>
                Keep as App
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
