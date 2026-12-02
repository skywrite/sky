import { Button, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { ReviewItem } from '../../../../service/handler/day/review/types.ts'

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
    <div className="sky-review-item">
      <div className="sky-review-copy">
        {item.href ? (
          <button
            type="button"
            className="sky-review-priority-title"
            aria-label={`Open record for ${item.title}`}
            disabled={busy}
            onClick={() => openSource(item.href!)}
          >
            {item.title} <span aria-hidden="true">↗</span>
          </button>
        ) : (
          <strong>{item.title}</strong>
        )}
        {completed && <p>Completed on this day</p>}
        {item.detail && <p>{item.detail}</p>}
        {item.blocked && <p>{item.blocked}</p>}
      </div>
      {editing && !item.blocked ? (
        <form
          className="sky-review-fields"
          onSubmit={(event) => {
            event.preventDefault()
            if (outcome.trim()) onSave(outcome.trim())
          }}
        >
          <TextInput
            label="What happened?"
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
        <div className="sky-review-actions">
          {!completed && (
            <>
              <Button size="sm" variant="primary-quiet" disabled={busy || Boolean(item.blocked)} onClick={onDone}>
                Done
              </Button>
              <Button size="sm" variant="primary" disabled={busy || !item.canCopy} onClick={onCopy}>
                Copy to today
              </Button>
            </>
          )}
          {!item.blocked && (
            <Button size="sm" disabled={busy} onClick={() => setEditing(true)}>
              Add outcome
            </Button>
          )}
          {!completed && (
            <Button size="sm" disabled={busy} onClick={onSkip}>
              Leave on this day
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
