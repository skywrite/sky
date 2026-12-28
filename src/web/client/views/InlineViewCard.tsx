import { Button } from '@mantine/core'
import { useState } from 'react'
import type { ViewBindings } from '#lib/views/dataset.ts'
import type { ViewDraftAnswer, ViewPhotoRef } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ViewFrame } from './ViewFrame.tsx'
import './InlineViewCard.css'

export interface KeepAppPayload extends ViewBindings {
  title: string
  summary?: string
  ownerKey?: string
  ownerName?: string
  code: string
  data?: string
  photos?: ViewPhotoRef[]
}

export interface InlineViewCardProps {
  title: string
  endpoint?: string
  compileInput?: { title?: string; code: string; data?: string }
  savePayload?: KeepAppPayload
  expanded?: boolean
  onExpand?: () => void
  onSubmitAnswer?: (answer: ViewDraftAnswer) => void
  onOpenApp?: (href: string) => void
}

export async function keepViewAsApp(payload: KeepAppPayload): Promise<{ slug: string; href: string }> {
  const response = await fetch('/apps/_api/kept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: payload.title,
      ...(payload.summary && { summary: payload.summary }),
      ...(payload.ownerKey && { ownerKey: payload.ownerKey }),
      ...(payload.ownerName && { ownerName: payload.ownerName }),
      source: 'chat',
      code: payload.code,
      dataset: payload.dataset,
      datasets: payload.datasets,
      ...(payload.data !== undefined && { data: payload.data }),
      ...(payload.photos?.length && { photos: payload.photos }),
    }),
  })
  const json = (await response.json().catch(() => null)) as { app?: { slug: string }; message?: string } | null
  if (!response.ok || !json?.app?.slug) {
    throw new Error(json?.message || 'Could not keep this view as an App.')
  }
  const slug = json.app.slug
  const href = payload.ownerKey
    ? `/agents/${encodeURIComponent(payload.ownerKey)}/apps/${encodeURIComponent(slug)}`
    : `/apps/${encodeURIComponent(slug)}`
  return { slug, href }
}

export function InlineViewCard({
  title,
  endpoint,
  compileInput,
  savePayload,
  expanded = false,
  onExpand,
  onSubmitAnswer,
  onOpenApp,
}: InlineViewCardProps) {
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

  if (expanded) {
    return (
      <button type="button" className="sky-inline-view-pill" onClick={onExpand}>
        <span className="sky-inline-view-pill-title">↗ {title}</span>
        <span className="sky-inline-view-pill-state">Open in canvas</span>
      </button>
    )
  }

  return (
    <section className="sky-inline-view" aria-label={title}>
      <header className="sky-inline-view-chrome">
        <span className="sky-inline-view-tag">
          <i aria-hidden="true" />
          <span>{title}</span>
        </span>
        <div className="sky-inline-view-actions">
          {onExpand && (
            <button type="button" className="sky-inline-view-chip" onClick={onExpand}>
              Expand
            </button>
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
              <button
                type="button"
                className="sky-inline-view-chip"
                disabled={saving}
                onClick={() => void handleKeep()}
              >
                {saving ? 'Saving…' : 'Keep as App'}
              </button>
            ))}
        </div>
      </header>

      <div className="sky-inline-view-body">
        <ViewFrame endpoint={endpoint} compileInput={compileInput} title={title} onAnswerChange={setAnswer} />
      </div>

      {saveError && (
        <p className="sky-inline-view-error" role="alert">
          {saveError}
        </p>
      )}

      {answer && onSubmitAnswer && (
        <footer className="sky-inline-view-foot">
          <Button variant="primary" size="xs" disabled={answer.ready === false} onClick={() => onSubmitAnswer(answer)}>
            {answer.label ?? 'Send to chat'}
          </Button>
        </footer>
      )}
    </section>
  )
}
