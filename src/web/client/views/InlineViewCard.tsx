import { Button, useComputedColorScheme } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { ViewBindings } from '#lib/views/dataset.ts'
import type { InlineMediaRef, ViewDraftAnswer, ViewPhotoRef } from '#lib/views/schema.ts'
import { inPlace } from '../shell/inPlace.ts'
import { exportCompiledDeckPdf, popOutDeck } from './deckSync.ts'
import type { DeckReport } from './kit/context.ts'
import { ViewFrame } from './ViewFrame.tsx'
import './InlineViewCard.css'

export interface KeepAppPayload extends ViewBindings {
  title: string
  kind?: 'app' | 'slides'
  summary?: string
  ownerKey?: string
  ownerName?: string
  code: string
  data?: string
  photos?: ViewPhotoRef[]
  inlineMedia?: InlineMediaRef[]
  mediaSlug?: string
}

export interface SavedAppLink {
  slug: string
  href: string
  ownerKey?: string
  kind?: 'app' | 'slides'
}

export interface InlineViewCardProps {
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
  expanded?: boolean
  onExpand?: () => void
  onSubmitAnswer?: (answer: ViewDraftAnswer) => void
  onOpenApp?: (href: string) => void
}

export async function keepViewAsApp(payload: KeepAppPayload): Promise<SavedAppLink> {
  const response = await fetch('/apps/_api/kept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: payload.title,
      ...(payload.kind && { kind: payload.kind }),
      ...(payload.summary && { summary: payload.summary }),
      ...(payload.ownerKey && { ownerKey: payload.ownerKey }),
      ...(payload.ownerName && { ownerName: payload.ownerName }),
      source: 'chat',
      code: payload.code,
      dataset: payload.dataset,
      datasets: payload.datasets,
      ...(payload.data !== undefined && { data: payload.data }),
      ...(payload.photos?.length && { photos: payload.photos }),
      ...(payload.inlineMedia?.length && { inlineMedia: payload.inlineMedia }),
    }),
  })
  const json = (await response.json().catch(() => null)) as {
    app?: { slug: string; kind?: 'app' | 'slides' }
    message?: string
  } | null
  if (!response.ok || !json?.app?.slug) {
    throw new Error(json?.message || 'Could not save this view.')
  }
  const slug = json.app.slug
  const kind = json.app.kind ?? payload.kind ?? 'app'
  const href =
    kind === 'slides'
      ? `/slides/${encodeURIComponent(slug)}`
      : payload.ownerKey
        ? `/agents/${encodeURIComponent(payload.ownerKey)}/apps/${encodeURIComponent(slug)}`
        : `/apps/${encodeURIComponent(slug)}`
  return {
    slug,
    href,
    kind,
    ...(kind !== 'slides' && payload.ownerKey && { ownerKey: payload.ownerKey }),
  }
}

export function InlineViewCard({
  title,
  endpoint,
  compileInput,
  savePayload,
  initialApp,
  manageHref,
  manageLabel,
  expanded = false,
  onExpand,
  onSubmitAnswer,
  onOpenApp,
}: InlineViewCardProps) {
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })
  const [answer, setAnswer] = useState<ViewDraftAnswer | null>(null)
  const [deckInfo, setDeckInfo] = useState<DeckReport | null>(null)
  const [sharedState, setSharedState] = useState<Record<string, unknown>>({})
  const [saving, setSaving] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [poppingOut, setPoppingOut] = useState(false)
  const [keptApp, setKeptApp] = useState<SavedAppLink | null>(initialApp ?? null)
  const [actionError, setActionError] = useState<string | null>(null)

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
    setActionError(null)
    try {
      await ensureSaved()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save App.')
    } finally {
      setSaving(false)
    }
  }

  const handlePopOut = async () => {
    if (!deckInfo || poppingOut || (!keptApp && !savePayload)) return
    setPoppingOut(true)
    setActionError(null)
    try {
      const result = await popOutDeck({
        slug: keptApp?.slug,
        ownerKey: keptApp?.ownerKey,
        kind: 'slides',
        ensureSaved: keptApp ? undefined : ensureSaved,
        state: { index: deckInfo.index, theme: deckInfo.theme, sharedState },
      })
      if (!result.ok && result.error) setActionError(result.error)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not pop out deck.')
    } finally {
      setPoppingOut(false)
    }
  }

  const handleExportPdf = async () => {
    if (!deckInfo || exportingPdf || (!compileInput && !savePayload)) return
    setExportingPdf(true)
    setActionError(null)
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
        theme: deckInfo.theme,
        sharedState,
        colorScheme,
      })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not export PDF.')
    } finally {
      setExportingPdf(false)
    }
  }

  const handleSharedStateChange = useCallback((key: string, value: unknown) => {
    setSharedState((prev) => ({ ...prev, [key]: value }))
  }, [])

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
          {deckInfo && (keptApp || savePayload) && (
            <button
              type="button"
              className="sky-inline-view-chip"
              disabled={poppingOut}
              onClick={() => void handlePopOut()}
            >
              {poppingOut ? 'Opening…' : 'Pop out'}
            </button>
          )}
          {deckInfo && (compileInput || savePayload) && (
            <button
              type="button"
              className="sky-inline-view-chip"
              disabled={exportingPdf}
              onClick={() => void handleExportPdf()}
            >
              {exportingPdf ? 'Exporting…' : 'Export PDF'}
            </button>
          )}
          {onExpand && (
            <button type="button" className="sky-inline-view-chip" onClick={onExpand}>
              Expand
            </button>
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
              <button
                type="button"
                className="sky-inline-view-chip"
                disabled={saving}
                onClick={() => void handleKeep()}
              >
                {saving ? 'Saving…' : deckInfo ? 'Save to Sky Made' : 'Keep as App'}
              </button>
            ))}
        </div>
      </header>

      <div className="sky-inline-view-body">
        <ViewFrame
          endpoint={endpoint}
          compileInput={compileInput}
          title={title}
          onAnswerChange={setAnswer}
          onDeckChange={setDeckInfo}
          onSharedStateChange={handleSharedStateChange}
        />
      </div>

      {actionError && (
        <p className="sky-inline-view-error" role="alert">
          {actionError}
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
