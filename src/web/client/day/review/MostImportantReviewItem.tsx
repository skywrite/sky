import { Button, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { ReviewItem } from '../../../../service/handler/day/review/types.ts'
import { ReviewIcon } from './ReviewIcon.tsx'

export function MostImportantReviewItem({
  item,
  completed,
  busy,
  initialOutcome,
  onDraft,
  onSave,
  onDone,
  onCopy,
  onSkip,
  openSource,
}: {
  item: ReviewItem
  completed: boolean
  busy: boolean
  initialOutcome: string
  onDraft: (text: string) => Promise<void>
  onSave: (text: string) => void
  onDone: () => void
  onCopy: () => void
  onSkip: () => void
  openSource: (href: string) => void
}) {
  const [outcome, setOutcome] = useState(initialOutcome)
  const [editing, setEditing] = useState(Boolean(initialOutcome))
  const [draftError, setDraftError] = useState(false)
  const change = (text: string) => {
    setOutcome(text)
    void onDraft(text).then(
      () => setDraftError(false),
      () => setDraftError(true),
    )
  }
  return (
    <div className="sky-review-item" data-kind="important" data-completed={completed || undefined}>
      <div className="sky-review-copy">
        <div className="sky-review-mi-head">
          {item.href ? (
            <button
              type="button"
              className="sky-review-priority-title"
              aria-label={`Open record for ${item.title}`}
              disabled={busy}
              onClick={() => openSource(item.href!)}
            >
              <span>{item.title}</span>
              <ReviewIcon name="arrow-up-right" size={15} />
            </button>
          ) : (
            <strong>{item.title}</strong>
          )}
          {completed && (
            <span className="sky-review-pill" data-tone="done">
              <ReviewIcon name="check" size={12} />
              Completed on this day
            </span>
          )}
        </div>
        {item.detail && <p className="sky-review-note">{item.detail}</p>}
        {item.blocked && (
          <p className="sky-review-blocked">
            <ReviewIcon name="alert" size={14} />
            <span>{item.blocked}</span>
          </p>
        )}
      </div>
      {editing && !item.blocked ? (
        <form
          className="sky-review-fields sky-review-outcome-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (outcome.trim()) onSave(outcome.trim())
          }}
        >
          <TextInput
            label="What happened?"
            placeholder="Capture where this landed…"
            value={outcome}
            maxLength={4000}
            autoFocus
            disabled={busy}
            error={draftError ? 'Your draft could not be saved. Keep the review open and try again.' : undefined}
            onChange={(event) => change(event.currentTarget.value)}
          />
          <div className="sky-review-actions">
            <Button type="submit" size="sm" variant="primary" disabled={busy || !outcome.trim()}>
              Save outcome
            </Button>
            <Button
              type="button"
              size="sm"
              className="sky-review-btn-soft"
              disabled={busy}
              onClick={() => {
                change('')
                setEditing(false)
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="sky-review-actions sky-review-mi-actions">
          {!completed && (
            <>
              <Button size="sm" variant="primary" disabled={busy || !item.canCopy} onClick={onCopy}>
                Copy to today
              </Button>
              <Button
                size="sm"
                className="sky-review-btn-soft sky-review-btn-done"
                leftSection={<ReviewIcon name="check" size={14} />}
                disabled={busy || Boolean(item.blocked)}
                onClick={onDone}
              >
                Done
              </Button>
            </>
          )}
          {!item.blocked && (
            <Button
              size="sm"
              className="sky-review-btn-soft"
              leftSection={<ReviewIcon name="note" size={14} />}
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              Add outcome
            </Button>
          )}
          {!completed && (
            <Button size="sm" className="sky-review-btn-quiet" disabled={busy} onClick={onSkip}>
              Leave on this day
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
