import { Badge, Button, Textarea, TextInput } from '@mantine/core'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import {
  type DeckEdits,
  moveSlideInEdits,
  setSlideNotesInEdits,
  toggleSlideHiddenInEdits,
} from '#lib/views/deckEdits.ts'
import type { AppMediaAsset } from '#lib/views/schema.ts'
import type { DeckReport } from '../views/kit/context.ts'
import './SlideEditorPanel.css'

export interface SlideEditorPanelProps {
  slug: string
  deckInfo: DeckReport
  deckEdits: DeckEdits | null
  media: readonly AppMediaAsset[]
  canUndoTweak: boolean
  onDeckEditsChange: (next: DeckEdits | null, nextActiveIndex?: number) => Promise<void>
  onTweak: (payload: {
    instruction: string
    slideIndex: number
    sourceIndex: number
    slideTitle?: string
    slideKicker?: string
  }) => Promise<string>
  onUndoTweak: () => Promise<void>
  onMediaChange: (nextMedia: AppMediaAsset[], reloadFrame?: boolean) => void
}

export function SlideEditorPanel({
  slug,
  deckInfo,
  deckEdits,
  media,
  canUndoTweak,
  onDeckEditsChange,
  onTweak,
  onUndoTweak,
  onMediaChange,
}: SlideEditorPanelProps) {
  const activeSlide = deckInfo.slides[deckInfo.index]
  const sourceIndex = activeSlide?.sourceIndex ?? deckInfo.index
  const notesText = (activeSlide?.notes ?? []).join('\n')

  const [notesDraft, setNotesDraft] = useState(notesText)
  const [savingNotes, setSavingNotes] = useState(false)
  const [savingOrg, setSavingOrg] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [tweaking, setTweaking] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setNotesDraft(notesText)
  }, [sourceIndex, notesText])

  if (!activeSlide) return null

  const currentOrder = deckInfo.slides.map((s) => s.sourceIndex)
  const hasOrderOrHiddenEdits = Boolean(deckEdits?.order?.length || deckEdits?.hidden?.length)
  const notesDirty = notesDraft.trim() !== notesText.trim()
  const slideLabel = activeSlide.title || activeSlide.kicker || `Slide ${deckInfo.index + 1}`

  async function applyOrg(next: DeckEdits | undefined, nextIndex?: number, feedback?: string) {
    if (savingOrg) return
    setSavingOrg(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      await onDeckEditsChange(next ?? null, nextIndex)
      if (feedback) setStatusMessage(feedback)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not update slide order.')
    } finally {
      setSavingOrg(false)
    }
  }

  const handleMove = (delta: -1 | 1) => {
    const target = deckInfo.index + delta
    if (target < 0 || target >= deckInfo.slideCount) return
    const next = moveSlideInEdits(deckEdits ?? undefined, currentOrder, deckInfo.index, target)
    void applyOrg(next, target, `Moved slide to position ${String(target + 1).padStart(2, '0')}.`)
  }

  const handleToggleHidden = () => {
    const next = toggleSlideHiddenInEdits(deckEdits ?? undefined, sourceIndex)
    void applyOrg(
      next,
      deckInfo.index,
      activeSlide.hidden ? 'Slide restored to Stage & PDF.' : 'Slide hidden from Stage & PDF.',
    )
  }

  const handleResetOrder = () => {
    const next = deckEdits?.notes ? { notes: deckEdits.notes } : undefined
    void applyOrg(next, 0, 'Restored original slide order and visibility.')
  }

  async function saveNotes() {
    if (savingNotes || !notesDirty) return
    setSavingNotes(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const lines = notesDraft
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const next = setSlideNotesInEdits(deckEdits ?? undefined, sourceIndex, lines)
      await onDeckEditsChange(next ?? null, deckInfo.index)
      setStatusMessage('Saved speaker notes.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not save speaker notes.')
    } finally {
      setSavingNotes(false)
    }
  }

  async function handleTweakSubmit(event: FormEvent) {
    event.preventDefault()
    const trimmed = instruction.trim()
    if (!trimmed || tweaking) return
    setTweaking(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const summary = await onTweak({
        instruction: trimmed,
        slideIndex: deckInfo.index,
        sourceIndex,
        slideTitle: activeSlide.title,
        slideKicker: activeSlide.kicker,
      })
      setInstruction('')
      setStatusMessage(summary || 'Updated slide.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not tweak this slide.')
    } finally {
      setTweaking(false)
    }
  }

  async function handleUndo() {
    if (undoing) return
    setUndoing(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      await onUndoTweak()
      setStatusMessage('Restored previous version.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not undo tweak.')
    } finally {
      setUndoing(false)
    }
  }

  async function handleFileUpload(file: File) {
    if (uploading) return
    setUploading(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}/media`, {
        method: 'POST',
        body: form,
      })
      const json = (await res.json().catch(() => null)) as {
        asset?: AppMediaAsset
        media?: AppMediaAsset[]
        message?: string
      } | null
      if (!res.ok || !json?.asset) {
        throw new Error(json?.message || 'Could not upload image.')
      }
      onMediaChange(json.media ?? [...media, json.asset], true)
      setStatusMessage(`Attached image “${json.asset.id}”. Mention “${json.asset.id}” above to place it on a slide.`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not upload image.')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleRemoveMedia(id: string) {
    if (removingId) return
    setRemovingId(id)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await fetch(`/apps/_api/kept/${encodeURIComponent(slug)}/media/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
      const json = (await res.json().catch(() => null)) as { media?: AppMediaAsset[]; message?: string } | null
      if (!res.ok) throw new Error(json?.message || 'Could not remove image.')
      onMediaChange(json?.media ?? media.filter((m) => m.id !== id), true)
      setStatusMessage(`Moved image “${id}” to Trash.`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not remove image.')
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <section className="sky-slide-editor" aria-label="Edit Slide">
      <div className="sky-slide-editor-top">
        <div className="sky-slide-editor-active">
          <span className="sky-slide-editor-slide-num">
            Slide {String(deckInfo.index + 1).padStart(2, '0')} / {String(deckInfo.slideCount).padStart(2, '0')}
          </span>
          <span className="sky-slide-editor-slide-name">{slideLabel}</span>
          {activeSlide.hidden && (
            <Badge variant="light" color="gray" size="xs">
              Hidden from Stage &amp; PDF
            </Badge>
          )}
        </div>

        <div className="sky-slide-editor-org" role="group" aria-label="Organize slides">
          <Button
            variant="secondary"
            size="xs"
            disabled={deckInfo.index === 0 || savingOrg}
            onClick={() => handleMove(-1)}
          >
            ← Move left
          </Button>
          <Button
            variant="secondary"
            size="xs"
            disabled={deckInfo.index >= deckInfo.slideCount - 1 || savingOrg}
            onClick={() => handleMove(1)}
          >
            Move right →
          </Button>
          <Button variant="secondary" size="xs" disabled={savingOrg} onClick={handleToggleHidden}>
            {activeSlide.hidden ? 'Show slide' : 'Hide slide'}
          </Button>
          {hasOrderOrHiddenEdits && (
            <Button variant="subtle" size="xs" disabled={savingOrg} onClick={handleResetOrder}>
              Reset order
            </Button>
          )}
        </div>
      </div>

      <form className="sky-slide-editor-tweak" onSubmit={(event) => void handleTweakSubmit(event)}>
        <TextInput
          className="sky-slide-editor-tweak-input"
          size="sm"
          aria-label="Tweak this slide with Sky"
          placeholder={`Ask Sky to tweak slide ${String(deckInfo.index + 1).padStart(2, '0')}…`}
          value={instruction}
          disabled={tweaking}
          onChange={(event) => setInstruction(event.currentTarget.value)}
        />
        <Button type="submit" variant="primary" size="xs" disabled={!instruction.trim()} loading={tweaking}>
          Tweak slide
        </Button>
        {canUndoTweak && (
          <Button variant="subtle" size="xs" loading={undoing} onClick={() => void handleUndo()}>
            Undo tweak
          </Button>
        )}
      </form>

      {statusMessage && (
        <p className="sky-slide-editor-status" role="status">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className="sky-slide-editor-error" role="alert">
          {errorMessage}
        </p>
      )}

      <div className="sky-slide-editor-grid">
        <div className="sky-slide-editor-card">
          <div className="sky-slide-editor-card-head">
            <h2>Speaker Notes</h2>
            <Button
              size="xs"
              variant="secondary"
              disabled={!notesDirty}
              loading={savingNotes}
              onClick={() => void saveNotes()}
            >
              Save notes
            </Button>
          </div>
          <Textarea
            aria-label={`Speaker notes for slide ${deckInfo.index + 1}`}
            placeholder="Add talking points for Presenter Console (one paragraph per line)…"
            autosize
            minRows={3}
            maxRows={8}
            value={notesDraft}
            onChange={(event) => setNotesDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault()
                void saveNotes()
              }
            }}
          />
          <div className="sky-slide-editor-notes-foot">
            <p className="sky-slide-editor-hint">Shown in Presenter Console and the Notes panel.</p>
          </div>
        </div>

        <div className="sky-slide-editor-card">
          <div className="sky-slide-editor-card-head">
            <h2>Slide Images</h2>
            <Button size="xs" variant="secondary" loading={uploading} onClick={() => fileInputRef.current?.click()}>
              Add image
            </Button>
            <input
              ref={fileInputRef}
              className="sky-slide-editor-file"
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml"
              aria-label="Upload slide image"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                if (file) void handleFileUpload(file)
              }}
            />
          </div>

          {media.length === 0 ? (
            <p className="sky-slide-editor-hint">
              Add a PNG, JPG, WebP, or SVG image here, then ask Sky to place it on a slide or use it as a cover
              background.
            </p>
          ) : (
            <>
              <div className="sky-slide-editor-media-list">
                {media.map((asset) => (
                  <span key={asset.id} className="sky-slide-editor-media-chip">
                    <button
                      type="button"
                      className="sky-slide-editor-media-use"
                      title={`Use image “${asset.id}” in tweak prompt`}
                      onClick={() =>
                        setInstruction((prev) =>
                          prev.trim()
                            ? `${prev.trim()} using image "${asset.id}"`
                            : `Add image "${asset.id}" to this slide`,
                        )
                      }
                    >
                      {asset.id}
                    </button>
                    <button
                      type="button"
                      className="sky-slide-editor-media-del"
                      disabled={removingId === asset.id}
                      aria-label={`Move image ${asset.id} to Trash`}
                      title="Move to Trash"
                      onClick={() => void handleRemoveMedia(asset.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <p className="sky-slide-editor-hint">Click an image ID to reference it in a slide tweak.</p>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
