import { Badge, Button } from '@mantine/core'
import { useState } from 'react'
import type { ViewDraftAnswer } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { type KeepAppPayload, keepViewAsApp } from './InlineViewCard.tsx'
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
  const [answer, setAnswer] = useState<ViewDraftAnswer | null>(null)
  const [saving, setSaving] = useState(false)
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

  return (
    <aside className="sky-split-canvas" aria-label={title}>
      <header className="sky-split-canvas-head">
        <div className="sky-split-canvas-title">
          <Badge variant="light" color="teal" size="xs">
            Live View
          </Badge>
          <h2>{title}</h2>
        </div>
        <div className="sky-split-canvas-actions">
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
          <ViewFrame endpoint={endpoint} compileInput={compileInput} title={title} onAnswerChange={setAnswer} />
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
