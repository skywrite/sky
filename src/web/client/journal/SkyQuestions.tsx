import { Button, Loader } from '@mantine/core'
import { useEffect, useRef } from 'react'
import type { JournalOperation } from '#lib/journal/types.ts'

export function SkyQuestions({
  operation,
  reviewed,
  busy,
  onRetry,
  onBack,
  onReview,
}: {
  operation?: JournalOperation
  reviewed: boolean
  busy: boolean
  onRetry(): void
  onBack(): void
  onReview(): void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const running = operation?.status === 'running'
  const failed = operation?.action === 'prepare' && operation.status === 'failed'
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <section className="sky-journal-suggestions">
      <h1 ref={heading} tabIndex={-1}>
        Sky’s questions
      </h1>
      {reviewed ? (
        <p>You’ve set these questions aside. You can revisit them in Your reflections.</p>
      ) : running ? (
        <div role="status" className="sky-journal-progress">
          <Loader size="sm" aria-hidden="true" />
          <span>
            {operation.action === 'prepare'
              ? `${operation.stage} The first question will open here.`
              : 'Finishing your follow-up, then preparing Sky’s questions…'}
          </span>
        </div>
      ) : failed ? (
        <div role="alert">
          <p>Sky couldn’t prepare your questions. {operation.error}</p>
        </div>
      ) : (
        <p>Sky can draw on your recent writing to choose what to ask next.</p>
      )}
      <div className="sky-journal-suggestion-actions">
        {reviewed ? (
          <Button onClick={onReview}>Your reflections</Button>
        ) : (
          !running && (
            <Button variant="primary" disabled={busy} onClick={onRetry}>
              {failed ? 'Retry questions' : 'Find my questions'}
            </Button>
          )
        )}
        {failed && (
          <Button component="a" href="/settings/ai">
            AI settings
          </Button>
        )}
      </div>
      <footer className="sky-journal-footer">
        <Button disabled={busy} onClick={onBack}>
          ← Back
        </Button>
      </footer>
    </section>
  )
}
